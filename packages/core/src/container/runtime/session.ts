// The container's one way to the control plane over HTTP: joining, the credential (kept here and nowhere else) and the requests made
// with it. Node's own pool carries them all.
import { setTimeout as sleep } from 'node:timers/promises';
import { getRunSignal } from '../../agent/providers/thread-context';
import { ChatLends } from '../../chat-lends';
import { CONTAINER_PATHS, CONTAINER_PROTOCOL_VERSION, type GitApproval, type JoinAnswer, type RefusalCode } from '../protocol';

export class Refused extends Error {
  override readonly name = 'Refused';

  constructor(
    readonly code: RefusalCode | 'unknown',
    message: string,
    readonly status: number
  ) {
    super(message);
  }
}

const FIRST_PAUSE_MS = 200;

export const MAX_PAUSE_MS = 10_000;

/** Grows from `first` to the longest pause, with some spread so that many containers do not ask together. */
export function pauseFor(attempt: number, first = FIRST_PAUSE_MS): number {
  return Math.min(first * 2 ** attempt, MAX_PAUSE_MS) * (0.8 + Math.random() * 0.2);
}

async function refusalOf(response: Response): Promise<Refused> {
  const body = (await response.json().catch(() => ({}))) as { code?: RefusalCode; message?: string };

  return new Refused(body.code ?? 'unknown', body.message ?? `The control plane answered ${response.status}.`, response.status);
}

/** An answer that may be different the next time. A limit is not: asking again cannot make room. */
const isPassing = (refusal: Refused) => refusal.code === 'unavailable' || [429, 502, 503, 504].includes(refusal.status);

export interface ControlRequest {
  method?: string;
  headers?: Record<string, string>;
  body?: string | Uint8Array;
  /** Stops the waiting. */
  signal?: AbortSignal;
}

/** The approvals of each chat, by the credential they are for, as the control plane signed them. */
export class HeldGitApprovals {
  private readonly tokens = new Map<string, Map<string, string>>();

  keep(approvals: readonly GitApproval[]): void {
    for (const { chatId, credentialId, token } of approvals) {
      const held = this.tokens.get(chatId) ?? new Map<string, string>();
      this.tokens.set(chatId, held.set(credentialId, token));
    }
  }

  ofChat(chatId: string): string[] {
    return [...(this.tokens.get(chatId)?.values() ?? [])];
  }

  forget(chatId: string): void {
    this.tokens.delete(chatId);
  }
}

export class ControlSession {
  /** What the control plane gave this container to carry for a chat, in memory only. It cannot read the key in a lend. */
  readonly lends = new ChatLends();
  readonly gitApprovals = new HeldGitApprovals();
  private readonly replacedListeners: (() => void)[] = [];
  private isReplaced = false;

  private constructor(private readonly joined: JoinAnswer) {}

  /** Trades the join token for a credential. The token works once, so only a request that never arrived is sent again. */
  static async join(hubUrl: string, joinToken: string, imageVersion: string): Promise<ControlSession> {
    const body = JSON.stringify({ joinToken, protocolVersion: CONTAINER_PROTOCOL_VERSION, imageVersion });
    for (let attempt = 0; ; attempt++) {
      let response: Response;
      try {
        response = await fetch(new URL(CONTAINER_PATHS.join, hubUrl), { method: 'POST', headers: { 'content-type': 'application/json' }, body });
      } catch (error) {
        if (attempt >= 8) {
          throw error;
        }

        await sleep(pauseFor(attempt));
        continue;
      }

      if (!response.ok) {
        throw await refusalOf(response);
      }

      return new ControlSession((await response.json()) as JoinAnswer);
    }
  }

  get ownerId(): string {
    return this.joined.ownerId;
  }

  get serverUrl(): string {
    return this.joined.serverUrl;
  }

  get orphanExitMs(): number {
    return this.joined.orphanExitMs;
  }

  /** For what cannot go through `request`: the event connection, git and the gateway. */
  get authorization(): string {
    return `Bearer ${this.joined.credential}`;
  }

  get credential(): string {
    return this.joined.credential;
  }

  onReplaced(listener: () => void): void {
    this.replacedListeners.push(listener);
  }

  /** A newer container has the user: every request from here on fails at once. */
  replaced(): void {
    if (this.isReplaced) {
      return;
    }

    this.isReplaced = true;
    this.replacedListeners.forEach((listener) => listener());
  }

  url(path: string): URL {
    return new URL(path, this.serverUrl);
  }

  /**
   * A request that is repeated until it is answered. The same bytes go every time, so a write that carries an ID is done once. It gives
   * up only when the run that asked is stopped, the caller's signal fires or the container was replaced.
   */
  async request(path: string, { method = 'GET', headers = {}, body, signal = getRunSignal() }: ControlRequest = {}): Promise<Response> {
    for (let attempt = 0; ; attempt++) {
      if (this.isReplaced) {
        throw new Refused('replaced', 'A newer container has taken over.', 409);
      }

      const { response, refusal } = await this.attempt(path, { method, headers, body });
      if (response) {
        return response;
      }

      if (refusal?.code === 'replaced') {
        this.replaced();
        throw refusal;
      }

      if (refusal && !isPassing(refusal)) {
        throw refusal;
      }

      // A run that was stopped still gets one try for each thing it saves, and no more waiting.
      if (signal?.aborted) {
        throw refusal ?? new Error('The control plane cannot be reached, and the run was stopped.');
      }

      await sleep(pauseFor(attempt), undefined, { signal }).catch(() => undefined);
    }
  }

  /** One try. Neither an answer nor a refusal means that nothing came back. */
  private async attempt(path: string, { method, headers, body }: ControlRequest): Promise<{ response?: Response; refusal?: Refused }> {
    try {
      const response = await fetch(this.url(path), {
        method,
        headers: { ...headers, authorization: this.authorization },
        body: body as BodyInit | undefined,
        redirect: 'error'
      });
      if (!response.ok) {
        return { refusal: await refusalOf(response) };
      }

      // Read here, so that an answer cut off half way is asked for again like one that never came.
      const content = response.status === 204 ? null : await response.arrayBuffer();

      return { response: new Response(content, { status: response.status, headers: response.headers }) };
    } catch (error) {
      console.warn(`[container] ${method} ${path.split('?')[0]} got no answer: ${(error as Error).message}`);

      return {};
    }
  }
}
