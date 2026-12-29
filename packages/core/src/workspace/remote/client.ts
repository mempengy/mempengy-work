// The control side of the executor channel: a `Workspace` whose every operation is sent to a compute runtime that dialed in.
// It is generated from the op table, so a new operation needs no code here. Tools cannot tell it from the local workspace.
import type { Turn, TurnHandler, TurnRequest } from './turns';
import { currentLease } from '../../run-lease-context';
import { randomUUID } from 'node:crypto';
import { currentChatId } from '../../agent/file-stamps';
import { decodeRpcValue, encodeRpcValue } from '@mempengy/shared/transport';
import { isRetryable, kindOfOperation, operationNames, splitOperation, type OperationName } from '../ops';
import type { FilesScope, Workspace } from '../types';
import { API_VERSION, parseFrame, type ComputeFrame, type ControlFrame, type RequestFrame, type ResponseFrame, type TurnCallFrame } from './frames';
import type { Link } from './link';
import { openTunnel, Tunnels } from '../../git-egress/tunnels';
import type { EgressHandler } from '../../git-egress/handler';

/** The connection dropped after a request that changes things was sent. It may or may not have happened. */
export class InterruptedError extends Error {
  override readonly name = 'InterruptedError';

  constructor(operation: string) {
    super(`The connection to the workspace was lost while ${operation} was running, so it is unknown whether it finished. Check before repeating it.`);
  }
}

/** No compute runtime is connected for this workspace, and none connected in time. */
export class ComputeUnavailableError extends Error {
  override readonly name = 'ComputeUnavailableError';
  readonly code = 'no_compute';

  constructor(message?: string) {
    super(message ?? 'No compute is connected to this workspace yet.');
  }
}

/** An error raised on compute, with the message and code it had there. */
export class RemoteError extends Error {
  constructor(
    message: string,
    readonly code?: string,
    readonly remoteName?: string
  ) {
    super(message);
  }
}

interface Pending {
  handle?: TurnHandler;
  calls?: Map<string, Promise<unknown>>;
  frame: RequestFrame;
  isRetryable: boolean;
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
}

export interface RemoteRuntimeOptions {
  /** How long a dropped connection may take to come back before requests in flight are given up. */
  graceMs?: number;
  /** How long a request waits for a runtime that is not connected yet. */
  connectTimeoutMs?: number;
  /** How long a request may take before compute gives it up. Unset: no limit (a command has its own timeout). */
  requestDeadlineMs?: number;
  /** What the server does for a computer's git traffic. Without it the computer is told there is nothing to route. */
  egress?: EgressHandler;
}

export class RemoteRuntime {
  readonly workspace: Workspace;
  runtimeId: string | null = null;
  expectedRuntimeId?: string;
  workspaceRoot: string | null = null;
  /** Whose runtime this is, set when the registry makes it. */ ownerId = '';
  private link: Link | null = null;
  private isReady = false;
  private readonly pending = new Map<string, Pending>();
  private readonly eventListeners = new Set<(channel: string, payload: unknown) => void>();
  private waiters: { resolve: () => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }[] = [];
  private graceTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly graceMs: number;
  private readonly connectTimeoutMs: number;
  private readonly requestDeadlineMs: number | undefined;
  private readonly egress: EgressHandler | undefined;
  private tunnels = new Tunnels((frame) => this.send(frame));

  constructor(options: RemoteRuntimeOptions = {}) {
    this.requestDeadlineMs = options.requestDeadlineMs;
    this.graceMs = options.graceMs ?? 30_000;
    this.connectTimeoutMs = options.connectTimeoutMs ?? 10_000;
    this.egress = options.egress;
    this.workspace = buildWorkspace((operation, args, extra) => this.call(operation, args, extra));
  }

  private readonly gaveUpListeners = new Set<(chatIds: string[]) => void>();

  /** Told which chats had a request in flight when the connection did not come back inside the grace window. */
  onGaveUp(listener: (chatIds: string[]) => void): void {
    this.gaveUpListeners.add(listener);
  }

  /** Hears what compute reports on its own: a job started, printed or ended. */
  onEvent(listener: (channel: string, payload: unknown) => void): void {
    this.eventListeners.add(listener);
  }

  get isConnected(): boolean {
    return this.isReady;
  }

  private readonly connectionListeners = new Set<(isConnected: boolean) => void>();

  /** Hears when the computer becomes ready or is lost. */
  onConnectionChange(listener: (isConnected: boolean) => void): void {
    this.connectionListeners.add(listener);
  }

  private setReady(isReady: boolean): void {
    if (this.isReady === isReady) {
      return;
    }

    this.isReady = isReady;
    for (const listener of this.connectionListeners) {
      listener(isReady);
    }
  }

  /** Takes a connection a compute runtime opened. A second one replaces the first, as after a reconnect. */
  attach(link: Link): void {
    this.link?.close();
    this.link = link;
    link.onMessage((text) => {
      if (this.link === link) {
        this.receive(link, text);
      }
    });
    link.onClose(() => {
      if (this.link === link) {
        this.lost();
      }
    });
  }

  close(): void {
    this.link?.close();
    this.link = null;
    this.setReady(false);
    this.failEverything(new ComputeUnavailableError());
  }

  private send(frame: ControlFrame): void {
    this.link?.send(JSON.stringify(frame));
  }

  private receive(link: Link, text: string): void {
    const frame = parseFrame<ComputeFrame>(text);
    if (!frame) {
      return;
    }

    switch (frame.type) {
      case 'hello': {
        if (this.expectedRuntimeId && frame.runtimeId !== this.expectedRuntimeId) {
          this.send({ type: 'refused', reason: 'This connection belongs to another computer.' });
          link.close();

          return;
        }
        if (frame.apiVersion !== API_VERSION) {
          this.send({
            type: 'refused',
            reason: `This compute runtime speaks version ${frame.apiVersion} of the workspace protocol and this server speaks ${API_VERSION}. Update whichever is older.`
          });
          link.close();

          return;
        }

        Object.assign(this, { runtimeId: frame.runtimeId, workspaceRoot: frame.workspaceRoot ?? null });
        this.send({ type: 'welcome', apiVersion: API_VERSION });
        this.becameReady();
        void this.sendConfig();

        return;
      }

      case 'turn-call':
        void this.handleTurnCall(frame);

        return;
      case 'response':
        this.settle(frame);

        return;

      case 'unknown': {
        const entry = this.pending.get(frame.id);
        if (entry?.isRetryable) {
          this.send(entry.frame);
        } else if (entry) {
          this.pending.delete(frame.id);
          entry.reject(new InterruptedError(entry.frame.op));
        }

        return;
      }

      case 'event':
        this.eventListeners.forEach((listener) => listener(frame.channel, decodeRpcValue(frame.payload)));

        return;

      case 'tunnel-open':
        void openTunnel({ egress: this.egress, ownerId: this.ownerId, tunnels: this.tunnels, send: (reply) => this.send(reply) }, frame);

        return;

      case 'tunnel-data':
      case 'tunnel-end':
        this.tunnels.receive(frame);

        return;

      case 'ping':
        this.send({ type: 'pong' });

        return;

      default:
    }
  }

  /** Tells the computer whether the server has git credentials to use for its owner, and which certificate it will answer with. */
  async sendConfig(): Promise<void> {
    if (!this.egress || !this.isReady) {
      return;
    }

    const config = await this.egress.configFor(this.ownerId);
    this.send({ type: 'config', isEgressActive: config.isActive, ...(config.isActive ? { egressCa: config.caCertificate } : {}) });
  }

  private becameReady(): void {
    this.setReady(true);
    if (this.graceTimer) {
      clearTimeout(this.graceTimer);
      this.graceTimer = null;
    }

    // What was in flight when the last connection dropped: ask compute how it ended, or send a read again.
    for (const [id, entry] of this.pending) {
      this.send(entry.isRetryable ? entry.frame : { type: 'resume', id });
    }

    for (const waiter of this.waiters) {
      clearTimeout(waiter.timer);
      waiter.resolve();
    }

    this.waiters = [];
  }

  private lost(): void {
    this.link = null;
    this.setReady(false);
    this.tunnels.closeAll();
    if (this.pending.size > 0 && !this.graceTimer) {
      this.graceTimer = setTimeout(() => {
        this.graceTimer = null;
        const chatIds = new Set<string>();
        for (const [id, entry] of [...this.pending]) {
          this.pending.delete(id);
          if (entry.frame.chatId) {
            chatIds.add(entry.frame.chatId);
          }

          entry.reject(new InterruptedError(entry.frame.op));
        }

        // The runs that were waiting on this computer cannot know how their last step ended: they are cut off, not failed.
        if (chatIds.size > 0) {
          for (const listener of this.gaveUpListeners) {
            listener([...chatIds]);
          }
        }
      }, this.graceMs);
      this.graceTimer.unref?.();
    }
  }

  private failEverything(error: Error): void {
    if (this.graceTimer) {
      clearTimeout(this.graceTimer);
      this.graceTimer = null;
    }

    for (const [id, entry] of [...this.pending]) {
      this.pending.delete(id);
      entry.reject(error);
    }

    for (const waiter of this.waiters) {
      clearTimeout(waiter.timer);
      waiter.reject(error);
    }

    this.waiters = [];
  }

  private async handleTurnCall(frame: TurnCallFrame) {
    const entry = this.pending.get(frame.turnId);
    if (!entry?.handle) {
      this.send({ type: 'turn-reply', id: frame.id, error: 'This turn is no longer active.' });

      return;
    }

    try {
      const calls = entry.calls!;
      const operation =
        calls.get(frame.id) ??
        entry.handle(decodeRpcValue(frame.request) as TurnRequest, (chunk) => this.send({ type: 'turn-chunk', id: frame.id, value: encodeRpcValue(chunk) }));
      calls.set(frame.id, operation);
      const value = await operation;
      this.send({ type: 'turn-reply', id: frame.id, value: encodeRpcValue(value) });
    } catch {
      this.send({ type: 'turn-reply', id: frame.id, error: 'The control plane refused or could not complete this operation.' });
    }
  }

  async runTurn(turn: Turn, handle: TurnHandler, signal: AbortSignal): Promise<string | null> {
    await this.waitUntilReady();
    const lease = currentLease();
    if (!lease || lease.threadId !== turn.options.threadId || signal.aborted) {
      throw new ComputeUnavailableError('This turn has no active lease.');
    }

    const id = randomUUID();
    const frame: RequestFrame = {
      type: 'request',
      id,
      op: 'turn.run',
      chatId: lease.threadId,
      epoch: lease.epoch,
      args: encodeRpcValue(turn)
    };
    const cancel = () => this.send({ type: 'cancel', id });
    signal.addEventListener('abort', cancel, { once: true });
    try {
      return await new Promise<string | null>((resolve, reject) => {
        this.pending.set(id, { frame, handle, calls: new Map(), isRetryable: false, resolve: (value) => resolve(value as string | null), reject });
        this.send(frame);
      });
    } finally {
      signal.removeEventListener('abort', cancel);
    }
  }

  private settle(frame: ResponseFrame): void {
    const entry = this.pending.get(frame.id);
    if (!entry) {
      return;
    }

    this.pending.delete(frame.id);
    if (frame.ok) {
      entry.resolve(decodeRpcValue(frame.result));
    } else {
      entry.reject(new RemoteError(frame.error?.message ?? 'The workspace failed.', frame.error?.code, frame.error?.name));
    }
  }

  private waitUntilReady(): Promise<void> {
    if (this.isReady) {
      return Promise.resolve();
    }

    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiters = this.waiters.filter((waiter) => waiter.timer !== timer);
        reject(new ComputeUnavailableError());
      }, this.connectTimeoutMs);
      this.waiters.push({ resolve, reject, timer });
    });
  }

  /** What compute needs to refuse this request if the run that sent it is no longer the chat's: its lease epoch, and when to give up. */
  private fencing(): { epoch?: number; deadline?: number } {
    const lease = currentLease();

    return {
      ...(lease ? { epoch: lease.epoch } : {}),
      ...(this.requestDeadlineMs ? { deadline: Date.now() + this.requestDeadlineMs } : {})
    };
  }

  private async call(operation: OperationName, args: unknown[], { scope, signal }: { scope?: FilesScope; signal?: AbortSignal } = {}): Promise<unknown> {
    await this.waitUntilReady();
    const id = randomUUID();
    // The chat the call is made for. What a chat has read is recorded on compute, per chat, so the request must say which.
    const chatId = currentChatId();
    const frame: RequestFrame = {
      type: 'request',
      id,
      op: operation,
      ...(scope ? { scope } : {}),
      ...(chatId ? { chatId } : {}),
      ...this.fencing(),
      args: encodeRpcValue(args)
    };

    return new Promise<unknown>((resolve, reject) => {
      this.pending.set(id, { frame, isRetryable: isRetryable(kindOfOperation(operation)), resolve, reject });
      this.send(frame);
      // An abort cannot cross the connection as data: it becomes a cancel for the request that is running.
      if (signal) {
        const cancel = () => this.send({ type: 'cancel', id });
        if (signal.aborted) {
          cancel();
        } else {
          signal.addEventListener('abort', cancel, { once: true });
        }
      }
    });
  }
}

type Caller = (operation: OperationName, args: unknown[], extra?: { scope?: FilesScope; signal?: AbortSignal }) => Promise<unknown>;

/** A workspace in which each operation of the table is a request. The file backend is built per scope, so its requests carry the scope. */
function buildWorkspace(call: Caller): Workspace {
  const families: Record<string, Record<string, unknown>> = {};
  const filesFor = (scope: FilesScope): Record<string, unknown> => {
    const backend: Record<string, unknown> = {};
    for (const operation of operationNames()) {
      const { family, method } = splitOperation(operation);
      if (family === 'files') {
        backend[method] = (...args: unknown[]) => call(operation, args, { scope });
      }
    }

    return backend;
  };

  for (const operation of operationNames()) {
    const { family, method } = splitOperation(operation);
    if (family === 'files') {
      continue;
    }

    families[family] ??= {};
    families[family][method] = (...args: unknown[]) => {
      // The signal of a command is the one thing in an argument that is not data.
      if (operation === 'exec.execute') {
        const [request, ...rest] = args as [{ signal?: AbortSignal }, ...unknown[]];
        const { signal, ...serializable } = request;

        return call(operation, [serializable, ...rest], { signal });
      }

      return call(operation, args);
    };
  }

  return { ...families, files: filesFor } as unknown as Workspace;
}
