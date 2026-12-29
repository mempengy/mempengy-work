import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import WebSocket from 'ws';

const CHROME_CANDIDATES = [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable'
];

export function findChromeExecutable(): string | null {
  const configured = process.env['PENGY_CHROME_PATH'];
  if (configured && existsSync(configured)) {
    return configured;
  }

  for (const candidate of CHROME_CANDIDATES) {
    if (existsSync(candidate)) {
      return candidate;
    }
  }

  return null;
}

interface PendingCall {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
}

/** How long Chrome has to leave before it is killed. */
const EXIT_WAIT_MS = 3000;

async function endChrome(child: ChildProcess, userDataDir: string): Promise<void> {
  if (child.pid !== undefined && child.exitCode === null && child.signalCode === null) {
    const gone = new Promise<void>((resolve) => child.once('exit', () => resolve()));
    const timer = setTimeout(() => child.kill('SIGKILL'), EXIT_WAIT_MS);
    child.kill('SIGTERM');
    await gone;
    clearTimeout(timer);
  }

  // Chrome's helpers may still be writing as it leaves.
  rmSync(userDataDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
}

type EventListener = (method: string, params: Record<string, unknown>, sessionId?: string) => void;

/** Minimal Chrome DevTools Protocol client over WebSocket (zero external browser driver dependencies). */
export class CdpClient {
  private nextId = 1;
  private readonly pending = new Map<number, PendingCall>();
  private readonly listeners = new Set<EventListener>();
  private readonly closeListeners = new Set<() => void>();

  private constructor(
    private readonly child: ChildProcess,
    private readonly ws: WebSocket,
    private readonly userDataDir: string
  ) {
    ws.on('message', (raw) => {
      try {
        const message = JSON.parse(String(raw)) as {
          id?: number;
          result?: unknown;
          error?: { message?: string };
          method?: string;
          params?: Record<string, unknown>;
          sessionId?: string;
        };

        if (typeof message.id === 'number') {
          const call = this.pending.get(message.id);
          if (!call) {
            return;
          }

          this.pending.delete(message.id);
          if (message.error) {
            call.reject(new Error(message.error.message ?? 'CDP command failed'));
          } else {
            call.resolve(message.result);
          }

          return;
        }

        if (message.method) {
          for (const listener of this.listeners) {
            listener(message.method, message.params ?? {}, message.sessionId);
          }
        }
      } catch {
        // Ignore malformed CDP frames.
      }
    });

    ws.on('close', () => {
      for (const call of this.pending.values()) {
        call.reject(new Error('Browser connection closed'));
      }

      this.pending.clear();
      for (const listener of this.closeListeners) {
        listener();
      }
    });
  }

  static async launch(): Promise<CdpClient> {
    const executable = findChromeExecutable();
    if (!executable) {
      throw new Error('Headless browser requires Chrome or Chromium (set PENGY_CHROME_PATH).');
    }

    const userDataDir = mkdtempSync(join(tmpdir(), 'pengy-chrome-'));
    const child = spawn(
      executable,
      [
        '--headless=new',
        '--remote-debugging-port=0',
        '--disable-gpu',
        '--no-sandbox',
        '--disable-dev-shm-usage',
        '--no-first-run',
        '--no-default-browser-check',
        `--user-data-dir=${userDataDir}`,
        'about:blank'
      ],
      { stdio: ['ignore', 'ignore', 'pipe'] }
    );

    try {
      return new CdpClient(child, await CdpClient.connect(child), userDataDir);
    } catch (error) {
      await endChrome(child, userDataDir);
      throw error;
    }
  }

  /** The socket of a Chrome that was just started, once it says where it listens. */
  private static async connect(child: ChildProcess): Promise<WebSocket> {
    const wsUrl = await new Promise<string>((resolveUrl, rejectUrl) => {
      let stderr = '';
      const timer = setTimeout(() => {
        child.kill('SIGKILL');
        rejectUrl(new Error('Timed out waiting for headless Chrome DevTools endpoint.'));
      }, 15_000);

      child.stderr?.on('data', (chunk: Buffer) => {
        stderr += chunk.toString('utf8');
        const match = /DevTools listening on (ws:\/\/[^\s]+)/.exec(stderr);
        if (match) {
          clearTimeout(timer);
          resolveUrl(match[1]);
        }
      });

      child.once('error', (error) => {
        clearTimeout(timer);
        rejectUrl(error);
      });
      child.once('exit', (code) => {
        clearTimeout(timer);
        rejectUrl(new Error(`Headless Chrome exited early (${code}): ${stderr.slice(0, 300)}`));
      });
    });

    const ws = new WebSocket(wsUrl);
    await new Promise<void>((resolveOpen, rejectOpen) => {
      ws.once('open', () => resolveOpen());
      ws.once('error', rejectOpen);
    });

    return ws;
  }

  onEvent(listener: EventListener): () => void {
    this.listeners.add(listener);

    return () => {
      this.listeners.delete(listener);
    };
  }

  onClose(listener: () => void): () => void {
    this.closeListeners.add(listener);

    return () => {
      this.closeListeners.delete(listener);
    };
  }

  send<Result = Record<string, unknown>>(method: string, params: object = {}, sessionId?: string): Promise<Result> {
    if (this.ws.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error('Headless browser is not connected.'));
    }

    const id = this.nextId++;

    return new Promise<Result>((resolveCall, rejectCall) => {
      this.pending.set(id, { resolve: resolveCall as (value: unknown) => void, reject: rejectCall });
      this.ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    });
  }

  /** Ends Chrome and removes its profile. Resolves once the process has gone. */
  close(): Promise<void> {
    this.listeners.clear();
    this.ws.close();

    return endChrome(this.child, this.userDataDir);
  }
}
