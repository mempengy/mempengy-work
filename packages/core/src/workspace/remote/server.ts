// The compute side of the executor channel: runs what control asks for against a local workspace and answers. It lives where the
// folders are. It keeps what it has run for a grace window after the connection drops, so a reconnect can ask how a request ended
// without running it twice.
import { TurnCalls } from './turn-calls';
import type { Turn, TurnRunner } from './turns';
import { runInChat } from '../../agent/file-stamps';
import { decodeRpcValue, encodeRpcValue } from '@mempengy/shared/transport';
import { operationNames, splitOperation, type OperationName } from '../ops';
import type { Workspace } from '../types';
import { API_VERSION, parseFrame, type ComputeFrame, type ControlFrame, type RequestFrame, type ResponseFrame } from './frames';
import type { Link } from './link';
import { ensureWorkspaceFolder, folderOfCall } from './workspace-folder';
import type { ComputeEgress } from '../../git-egress/compute-egress';

export interface ComputeRuntimeOptions {
  runTurn?: TurnRunner;
  runtimeId: string;
  /** How long to keep the outcome of a request, and let a request go on running, after the connection drops. */
  graceMs?: number;
  /** What to tell control about when a connection opens, so it catches up on what happened while it was away. */
  snapshot?: () => { channel: string; payload: unknown }[];
  /** What the server says about git egress, and the connections it carries. */
  egress?: ComputeEgress;
  /** The folder where this computer keeps projects, told to control when it connects. */
  workspaceRoot?: string;
}

export class ComputeRuntime {
  private readonly calls = new TurnCalls((frame) => this.send(frame));
  private link: Link | null = null;
  private readonly running = new Map<string, { done: Promise<ResponseFrame>; abort: AbortController; chatId?: string; epoch?: number }>();
  private readonly finished = new Map<string, { response: ResponseFrame; timer: ReturnType<typeof setTimeout> }>();
  private readonly graceMs: number;
  private lastActivityAt = Date.now();
  private readonly known = new Set<string>(operationNames());
  /** The highest lease epoch seen for each chat: a request with a lower one is from a run that lost the chat. */
  private readonly epochs = new Map<string, number>();

  constructor(
    private readonly local: Workspace,
    private readonly options: ComputeRuntimeOptions
  ) {
    if (options.runTurn) {
      this.known.add('turn.run');
    }
    this.graceMs = options.graceMs ?? 30_000;
  }

  /** Says hello on a new connection and serves it. Called again after each reconnect; what is running carries on. */
  attach(link: Link, onRefused: (reason: string) => void = () => undefined): void {
    this.link = link;
    this.options.egress?.attach((frame) => this.send(frame));
    link.onMessage((text) => {
      if (this.link === link) {
        this.receive(text, onRefused);
      }
    });
    link.onClose(() => {
      if (this.link === link) {
        this.calls.disconnect();
        this.link = null;
        this.options.egress?.attach(null);
      }
    });
    this.send({
      type: 'hello',
      apiVersion: API_VERSION,
      runtimeId: this.options.runtimeId,
      families: [...new Set([...this.known].map((name) => name.split('.')[0]))],
      ...(this.options.workspaceRoot ? { workspaceRoot: this.options.workspaceRoot } : {})
    });
    for (const { channel, payload } of this.options.snapshot?.() ?? []) {
      this.push(channel, payload);
    }
  }

  /** Says something is going on, so an idle computer does not stop. */
  noteActivity(): void {
    this.lastActivityAt = Date.now();
  }

  /** How long nothing has been asked of this computer, or 0 while something runs. */
  idleForMs(): number {
    return this.running.size > 0 ? 0 : Date.now() - this.lastActivityAt;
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

    this.calls.disconnect();
    this.finished.clear();
    this.options.egress?.attach(null);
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
      case 'turn-chunk':
      case 'turn-reply':
        this.calls.receive(frame);

        return;
      case 'request':
        this.noteActivity();
        this.start(frame);

        return;
      case 'resume':
        this.resume(frame.id);

        return;
      case 'cancel':
        this.running.get(frame.id)?.abort.abort();

        return;
      case 'config':
        this.options.egress?.configure(frame);

        return;
      case 'tunnel-answer':
      case 'tunnel-data':
      case 'tunnel-end':
        this.options.egress?.receive(frame);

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
    const refusal = this.refusalFor(frame);
    if (refusal) {
      this.finish(frame.id, refusal);

      return;
    }

    const deadlineTimer = frame.deadline ? setTimeout(() => abort.abort(), Math.max(0, frame.deadline - Date.now())) : undefined;
    deadlineTimer?.unref?.();
    const done = this.run(frame, abort.signal).then((response) => {
      clearTimeout(deadlineTimer);
      this.running.delete(frame.id);
      this.noteActivity();

      return this.finish(frame.id, response);
    });
    this.running.set(frame.id, { done, abort, chatId: frame.chatId, epoch: frame.epoch });
  }

  private finish(id: string, response: ResponseFrame): ResponseFrame {
    const timer = setTimeout(() => this.finished.delete(id), this.graceMs);
    timer.unref?.();
    this.finished.set(id, { response, timer });
    this.send(response);

    return response;
  }

  /**
   * Fencing. A request from a run whose lease epoch is lower than one already seen for the chat is refused: that run lost the chat and
   * must change nothing. A higher epoch takes the chat over: what the older run still has going here is stopped. A request past its
   * deadline is refused too, since whoever sent it has given up on it.
   */
  private refusalFor(frame: RequestFrame): ResponseFrame | null {
    const failure = (name: string, message: string): ResponseFrame => ({ type: 'response', id: frame.id, ok: false, error: { message, name, code: name } });
    if (frame.deadline !== undefined && frame.deadline <= Date.now()) {
      return failure('deadline_exceeded', 'The request was already past its deadline when it arrived.');
    }

    if (frame.chatId === undefined || frame.epoch === undefined) {
      return null;
    }

    const highest = this.epochs.get(frame.chatId) ?? 0;
    if (frame.epoch < highest) {
      return failure('stale_epoch', 'Another server has taken over this chat, so this request was refused.');
    }

    if (frame.epoch > highest) {
      for (const [, work] of this.running) {
        if (work.chatId === frame.chatId && work.epoch !== undefined && work.epoch < frame.epoch) {
          work.abort.abort();
        }
      }
    }

    // Remembered per chat, newest last, so a long-lived compute does not grow without bound.
    this.epochs.delete(frame.chatId);
    this.epochs.set(frame.chatId, frame.epoch);
    if (this.epochs.size > 10_000) {
      this.epochs.delete(this.epochs.keys().next().value as string);
    }

    return null;
  }

  private async run(frame: RequestFrame, signal: AbortSignal): Promise<ResponseFrame> {
    try {
      if (!this.known.has(frame.op)) {
        throw new Error(`This compute runtime has no operation named ${frame.op}.`);
      }

      if (frame.op === 'turn.run' && this.options.runTurn) {
        const turn = decodeRpcValue(frame.args) as Turn;
        if (!frame.chatId || frame.chatId !== turn.options.threadId || !frame.epoch) {
          throw new Error('Missing turn assignment.');
        }

        ensureWorkspaceFolder(turn.options.workspace);
        const result = await runInChat(frame.chatId, () => this.options.runTurn!(turn, this.local, this.calls.channel(frame.id, signal)));

        return { type: 'response', id: frame.id, ok: true, result };
      }

      const operation = frame.op as OperationName;
      const { family, method } = splitOperation(operation);
      const args = decodeRpcValue(frame.args) as unknown[];
      if (operation === 'exec.execute') {
        (args[0] as { signal?: AbortSignal }).signal = signal;
      }

      ensureWorkspaceFolder(folderOfCall(operation, args, frame.scope));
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
