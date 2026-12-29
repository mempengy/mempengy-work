// The person's yes to a git credential, taken from their own answer and not from the container's word. The control plane sees the
// question as it passes to the window and the window's answer as it passes to the container, and records the approval itself.
import type { Decision } from '@mempengy/shared/events';
import { isRecord } from '@mempengy/shared/guards';
import type { GitCredentials } from '../../git-credentials';
import type { GitApprovals } from '../../git-egress/approvals';

const TOOL = 'credential_access';

/** The calls a chat is asking about, in the order they are answered, or nothing when it cannot be told which the person saw. */
type AskedCall = { host: string; path: string } | undefined;
type Asked = AskedCall[] | 'unclear';

export interface GitApprovalParts {
  credentials: Pick<GitCredentials, 'find'>;
  approvals: Pick<GitApprovals, 'allow'>;
}

const text = (value: unknown) => (typeof value === 'string' ? value : '');

function askedIn(args: unknown): AskedCall {
  const { host, path } = isRecord(args) ? args : {};

  return text(host) ? { host: text(host), path: `/${text(path)}` } : undefined;
}

/** What one request of a question shows the person, and what it asks a credential for. */
function readRequest(request: unknown) {
  const call = isRecord(request) && isRecord(request.call) ? request.call : undefined;
  if (!isRecord(request) || call?.name !== TOOL) {
    return { shown: request, asked: undefined };
  }

  const { description: _description, ...shown } = request;

  return { shown, asked: askedIn(call.args) };
}

/** The run event a window channel carries, if it carries one. */
function runEventIn(channel: string, payload: unknown) {
  const item = channel === 'chat:delta' && isRecord(payload) && isRecord(payload.item) ? payload.item : undefined;
  const event = item?.kind === 'event' && isRecord(item.event) ? item.event : undefined;

  return isRecord(payload) && item && event ? { payload, item, event } : undefined;
}

/** What the person's decision approves: what was asked, or what they changed it to. */
function approvedIn(call: AskedCall, decision: Decision | undefined): AskedCall {
  if (decision?.type === 'edit') {
    return askedIn(decision.args);
  }

  return decision?.type === 'approve' ? call : undefined;
}

export class GitApprovalRequests {
  /** By user and chat. */
  private readonly pending = new Map<string, Asked>();

  constructor(private readonly parts: GitApprovalParts) {}

  /**
   * Sees an event on its way from a container to the windows, and returns what the window is shown: a request for a git credential
   * without the description, so that the card says only what the call itself says.
   */
  takeEvent(ownerId: string, channel: string, payload: unknown): unknown {
    const found = runEventIn(channel, payload);
    if (!found) {
      return payload;
    }

    const { event, item } = found;
    const key = JSON.stringify([ownerId, found.payload.threadId]);
    if (event.type === 'decision' || event.type === 'run_end') {
      // A run that ends to ask keeps its question.
      if (event.type === 'decision' || event.reason !== 'interrupted') {
        this.pending.delete(key);
      }

      return payload;
    }

    if (event.type !== 'interrupt' || !Array.isArray(event.requests)) {
      return payload;
    }

    const requests = event.requests.map(readRequest);
    const asked: Asked = requests.map((request) => request.asked);
    if (asked.some(Boolean) || this.pending.has(key)) {
      const before = this.pending.get(key);
      // A second, different question before an answer: the person may be answering either, so neither is taken as approved.
      this.pending.set(key, before && JSON.stringify(before) !== JSON.stringify(asked) ? 'unclear' : asked);
    }

    return { ...found.payload, item: { ...item, event: { ...event, requests: requests.map((request) => request.shown) } } };
  }

  /** Sees a window's call on its way to the container, and approves what the person approved in it. */
  async takeCall(ownerId: string, channel: string, args: readonly unknown[]): Promise<void> {
    const [chatId, decisions] = args;
    if (channel !== 'agent:resume' || typeof chatId !== 'string' || !Array.isArray(decisions)) {
      return;
    }

    const key = JSON.stringify([ownerId, chatId]);
    const asked = this.pending.get(key);
    this.pending.delete(key);
    if (!asked || asked === 'unclear') {
      return;
    }

    for (const [i, call] of asked.entries()) {
      const decision = decisions[i] as Decision | undefined;
      const wanted = approvedIn(call, decision);
      if (!call || !wanted) {
        continue;
      }

      const credential = await this.parts.credentials.find(ownerId, wanted.host, wanted.path);
      if (credential) {
        this.parts.approvals.allow(chatId, credential.id);
      }
    }
  }
}
