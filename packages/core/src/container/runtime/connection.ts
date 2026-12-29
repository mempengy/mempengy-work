// The container's event connection: window calls come down it, their answers and the events for windows go up. It survives drops: it
// reconnects with growing pauses, sends unconfirmed events again and never runs a call twice.
import type { LentModel } from '../../chat-lends';
import { WebSocket } from 'ws';
import { CONTAINER_PATHS, CONTAINER_PROTOCOL_VERSION, type ContainerFrame, type ControlFrame, type GitApproval } from '../protocol';
import { decodeMessage, encodeMessage } from '../../data/wire';
import { describeError } from '../../data/errors';
import { pauseFor, type ControlSession } from './session';

export type StatusReport = Omit<Extract<ContainerFrame, { type: 'status' }>, 'type'>;

/** What goes with one call: what ends it, the model lent for the turn it may start, and the git credentials the person approved in it. */
export interface CallScope {
  signal: AbortSignal;
  lentModel?: LentModel;
  gitApprovals?: GitApproval[];
}

export interface ConnectionHandlers {
  /** Answers a window's call. */
  call(channel: string, senderId: string, args: unknown[], scope: CallScope): Promise<unknown>;
  notice(topic: Extract<ControlFrame, { type: 'notice' }>['topic'], payload: unknown): void;
  stop(reason: Extract<ControlFrame, { type: 'stop' }>['reason'], deadlineAt: number): void;
  /** Called after each welcome, before `ready` is said: copies are read (again) here. `isFirst` for the first time. */
  welcomed(isFirst: boolean): Promise<void>;
}

/** How many calls' answers are remembered, so that a call sent again is answered and not done. */
const KEPT_ANSWERS = 1000;
const MAX_KEPT_EVENTS = 5000;
const KEEP_ALIVE_MS = 15_000;

interface KeptEvent {
  frame: Extract<ContainerFrame, { type: 'event' }>;
  text: string;
}

/** The text of an answer as it is being written: the first to go when a window cannot be kept up with. */
const isStreamedText = (payload: unknown) => {
  const event = (payload as { item?: { event?: { type?: string } } } | null)?.item?.event;

  return event?.type === 'token' || event?.type === 'thought';
};

export class ControlConnection {
  private socket?: WebSocket;
  private sequence = 0;
  private events: KeptEvent[] = [];
  private readonly answers = new Map<string, string>();
  private readonly running = new Map<string, AbortController>();
  private isClosed = false;
  private isReady = false;
  private attempt = 0;
  private hasBeenWelcomed = false;
  private lastStatus?: StatusReport;
  private reconnect?: ReturnType<typeof setTimeout>;
  private keepAlive?: ReturnType<typeof setInterval>;
  private disconnectedAt?: number = Date.now();

  constructor(
    private readonly session: ControlSession,
    private readonly workspaceRoot: string,
    private readonly handlers: ConnectionHandlers
  ) {}

  /** How long there has been no connection, in milliseconds. */
  get disconnectedFor(): number {
    return this.disconnectedAt === undefined ? 0 : Date.now() - this.disconnectedAt;
  }

  open(): void {
    if (this.isClosed) {
      return;
    }

    const url = this.session.url(CONTAINER_PATHS.events);
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    const socket = new WebSocket(url, { headers: { authorization: this.session.authorization }, maxPayload: 150_000_000 });
    this.socket = socket;
    let isAlive = true;
    socket.on('open', () => {
      this.write({ type: 'hello', protocolVersion: CONTAINER_PROTOCOL_VERSION, workspaceRoot: this.workspaceRoot });
      this.keepAlive = setInterval(() => {
        if (!isAlive) {
          return socket.terminate();
        }

        isAlive = false;
        socket.ping();
      }, KEEP_ALIVE_MS);
      this.keepAlive.unref();
    });
    socket.on('pong', () => (isAlive = true));
    socket.on('message', (message) => this.receive(socket, String(message)));
    socket.on('unexpected-response', (_request, response) => {
      const chunks: Buffer[] = [];
      response.on('data', (chunk: Buffer) => chunks.push(chunk));
      response.on('end', () => {
        if (Buffer.concat(chunks).toString().includes('"replaced"')) {
          this.session.replaced();
        }

        socket.terminate();
      });
    });
    socket.on('error', (error) => console.warn(`[container] The event connection failed: ${error.message}`));
    socket.on('close', () => this.dropped(socket));
  }

  private dropped(socket: WebSocket): void {
    if (this.socket !== socket) {
      return;
    }

    clearInterval(this.keepAlive);
    this.socket = undefined;
    this.isReady = false;
    this.disconnectedAt ??= Date.now();
    if (!this.isClosed) {
      this.reconnect = setTimeout(() => this.open(), pauseFor(this.attempt++));
    }
  }

  private write(frame: ContainerFrame): void {
    if (this.socket?.readyState === WebSocket.OPEN) {
      this.socket.send(JSON.stringify(frame));
    }
  }

  private receive(socket: WebSocket, text: string): void {
    let frame: ControlFrame;
    try {
      frame = JSON.parse(text) as ControlFrame;
    } catch {
      return;
    }

    switch (frame.type) {
      case 'welcome':
        void this.welcome(socket);
        break;
      case 'ping':
        this.write({ type: 'pong' });
        break;
      case 'received': {
        const { sequence } = frame;
        this.events = this.events.filter((event) => event.frame.sequence > sequence);
        break;
      }

      case 'call':
        void this.answer(frame);
        break;
      case 'cancel':
        this.running.get(frame.id)?.abort();
        break;
      case 'notice':
        this.handlers.notice(frame.topic, frame.payload === undefined ? undefined : decode(frame.payload));
        break;
      case 'stop':
        this.handlers.stop(frame.reason, frame.deadlineAt);
        break;
    }
  }

  private async welcome(socket: WebSocket): Promise<void> {
    const isFirst = !this.hasBeenWelcomed;
    try {
      await this.handlers.welcomed(isFirst);
    } catch (error) {
      console.warn(`[container] Could not get ready: ${(error as Error).message}`);
      socket.terminate();

      return;
    }

    if (this.socket !== socket) {
      return;
    }

    this.hasBeenWelcomed = true;
    this.attempt = 0;
    this.disconnectedAt = undefined;
    this.isReady = true;
    this.write({ type: 'ready' });
    this.events.forEach((event) => socket.send(event.text));
    if (this.lastStatus) {
      this.write({ type: 'status', ...this.lastStatus });
    }
  }

  private async answer({ id, channel, senderId, args, lentModel, gitApprovals }: Extract<ControlFrame, { type: 'call' }>): Promise<void> {
    const kept = this.answers.get(id);
    if (kept !== undefined) {
      this.socket?.send(kept);

      return;
    }

    if (this.running.has(id)) {
      return;
    }

    const controller = new AbortController();
    this.running.set(id, controller);
    let frame: ContainerFrame;
    try {
      const value = await this.handlers.call(channel, senderId, args.map(decode), { signal: controller.signal, lentModel, gitApprovals });
      frame = { type: 'answer', id, isOk: true, ...(value === undefined ? {} : { value: encode(value) }) };
    } catch (error) {
      frame = { type: 'answer', id, isOk: false, error: describeError(error) };
    }

    this.running.delete(id);
    const text = JSON.stringify(frame);
    this.answers.set(id, text);
    for (const oldest of this.answers.keys()) {
      if (this.answers.size <= KEPT_ANSWERS) {
        break;
      }

      this.answers.delete(oldest);
    }

    this.socket?.send(text);
  }

  /** Something for one window, or for all of the user's. Kept until the control plane says it has it. */
  sendEvent(senderId: string | null, channel: string, payload: unknown): void {
    const frame = { type: 'event' as const, sequence: ++this.sequence, senderId, channel, payload: payload === undefined ? null : encode(payload) };
    const event = { frame, text: JSON.stringify(frame) };
    this.events.push(event);
    if (this.events.length > MAX_KEPT_EVENTS) {
      const streamed = this.events.findIndex((kept) => isStreamedText(kept.frame.payload));
      this.events.splice(Math.max(streamed, 0), 1);
    }

    if (this.isReady) {
      this.socket?.send(event.text);
    }
  }

  sendStatus(status: StatusReport): void {
    if (JSON.stringify(status) === JSON.stringify(this.lastStatus)) {
      return;
    }

    this.lastStatus = status;
    if (this.isReady) {
      this.write({ type: 'status', ...status });
    }
  }

  /** Waits a while for the events to be confirmed, so that the last of a run is not lost with the process. */
  async flush(timeoutMs: number): Promise<void> {
    const until = Date.now() + timeoutMs;
    while (this.events.length && this.isReady && Date.now() < until) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }

  close(): void {
    this.isClosed = true;
    clearTimeout(this.reconnect);
    clearInterval(this.keepAlive);
    this.socket?.close();
  }
}

/** Values inside a frame are written as `data/wire.ts` writes them. */
const encode = (value: unknown): unknown => (JSON.parse(encodeMessage({ isOk: true, value })) as { value: unknown }).value;
const decode = (value: unknown): unknown => (decodeMessage(JSON.stringify({ isOk: true, value })) as { value: unknown }).value;
