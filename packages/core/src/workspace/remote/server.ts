// The compute side of the executor channel: runs what control asks for against a local workspace and answers. It lives where the
// folders are. It keeps what it has run for a grace window after the connection drops, so a reconnect can ask how a request ended
// without running it twice.
import { runInChat } from '../../agent/file-stamps';
import { decodeRpcValue, encodeRpcValue } from '@mempengy/shared/transport';
import { operationNames, splitOperation, type OperationName } from '../ops';
import type { Workspace } from '../types';
import { API_VERSION, parseFrame, type ComputeFrame, type ControlFrame, type RequestFrame, type ResponseFrame } from './frames';
import type { Link } from './link';

export interface ComputeRuntimeOptions {
  runtimeId: string;
  /** How long to keep the outcome of a request, and let a request go on running, after the connection drops. */
  graceMs?: number;
  /** What to tell control about when a connection opens, so it catches up on what happened while it was away. */
  snapshot?: () => { channel: string; payload: unknown }[];
}

export class ComputeRuntime {
  private link: Link | null = null;
  private readonly running = new Map<string, { done: Promise<ResponseFrame>; abort: AbortController }>();
  private readonly finished = new Map<string, { response: ResponseFrame; timer: ReturnType<typeof setTimeout> }>();
  private readonly graceMs: number;
  private readonly known = new Set<string>(operationNames());

  constructor(
    private readonly local: Workspace,
    private readonly options: ComputeRuntimeOptions
  ) {
    this.graceMs = options.graceMs ?? 30_000;
  }

  /** Says hello on a new connection and serves it. Called again after each reconnect; what is running carries on. */
  attach(link: Link, onRefused: (reason: string) => void = () => undefined): void {
    this.link = link;
    link.onMessage((text) => {
      if (this.link === link) {
        this.receive(text, onRefused);
      }
    });
    link.onClose(() => {
      if (this.link === link) {
        this.link = null;
      }
    });
    this.send({
      type: 'hello',
      apiVersion: API_VERSION,
      runtimeId: this.options.runtimeId,
      families: [...new Set([...this.known].map((name) => name.split('.')[0]))]
    });
    for (const { channel, payload } of this.options.snapshot?.() ?? []) {
      this.push(channel, payload);
    }
  }

  /** Tells control something that happened here. Lost if no connection is open: the snapshot at the next connection makes up for it. */
  push(channel: string, payload: unknown): void {
    this.send({ type: 'event', channel, payload: encodeRpcValue(payload) });
  }

  /** Ends everything still running, as when compute shuts down. */
  stop(): void {
    for (const entry of this.running.values()) {
      entry.abort.abort();
    }

    for (const entry of this.finished.values()) {
      clearTimeout(entry.timer);
    }

    this.finished.clear();
    this.link?.close();
    this.link = null;
  }

  private send(frame: ComputeFrame): void {
    this.link?.send(JSON.stringify(frame));
  }

  private receive(text: string, onRefused: (reason: string) => void): void {
    const frame = parseFrame<ControlFrame>(text);
    if (!frame) {
      return;
    }

    switch (frame.type) {
      case 'refused':
        onRefused(frame.reason);

        return;
      case 'request':
        this.start(frame);

        return;
      case 'resume':
        this.resume(frame.id);

        return;
      case 'cancel':
        this.running.get(frame.id)?.abort.abort();

        return;
      case 'ping':
        this.send({ type: 'pong' });

        return;
      default:
    }
  }

  /** Answers a request that was sent before: from memory when it finished, when it ends if it is running, or "unknown". */
  private resume(id: string): void {
    const done = this.finished.get(id);
    if (done) {
      this.send(done.response);

      return;
    }

    const live = this.running.get(id);
    if (live) {
      void live.done.then((response) => this.send(response));

      return;
    }

    this.send({ type: 'unknown', id });
  }

  private start(frame: RequestFrame): void {
    // The same id again is the same request: a read sent once more after a reconnect, never a second run.
    if (this.finished.has(frame.id) || this.running.has(frame.id)) {
      this.resume(frame.id);

      return;
    }

    const abort = new AbortController();
    const done = this.run(frame, abort.signal).then((response) => {
      this.running.delete(frame.id);
      const timer = setTimeout(() => this.finished.delete(frame.id), this.graceMs);
      timer.unref?.();
      this.finished.set(frame.id, { response, timer });
      this.send(response);

      return response;
    });
    this.running.set(frame.id, { done, abort });
  }

  private async run(frame: RequestFrame, signal: AbortSignal): Promise<ResponseFrame> {
    try {
      if (!this.known.has(frame.op)) {
        throw new Error(`This compute runtime has no operation named ${frame.op}.`);
      }

      const operation = frame.op as OperationName;
      const { family, method } = splitOperation(operation);
      const args = decodeRpcValue(frame.args) as unknown[];
      if (operation === 'exec.execute') {
        (args[0] as { signal?: AbortSignal }).signal = signal;
      }

      let target: unknown;
      if (family === 'files') {
        target = this.local.files(frame.scope ?? { workspace: '' });
      } else {
        target = this.local[family];
      }

      const call = (target as Record<string, (...input: unknown[]) => unknown>)[method];
      const result = await (frame.chatId ? runInChat(frame.chatId, () => call.apply(target, args)) : call.apply(target, args));

      return { type: 'response', id: frame.id, ok: true, result: encodeRpcValue(result) };
    } catch (error) {
      const failure = error as NodeJS.ErrnoException;

      return {
        type: 'response',
        id: frame.id,
        ok: false,
        error: {
          message: failure?.message ?? String(error),
          ...(failure?.name ? { name: failure.name } : {}),
          ...(failure?.code ? { code: String(failure.code) } : {})
        }
      };
    }
  }
}
