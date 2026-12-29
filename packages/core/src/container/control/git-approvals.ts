// The person's yes to a git credential, taken from their own answer and not from the container's word. The control plane sees the
// question as it passes to the window and the window's answer as it passes to the container, and signs the approval itself.
import type { Decision } from '@mempengy/shared/events';
import { isRecord } from '@mempengy/shared/guards';
import type { GitCredentials } from '../../git-credentials';
import type { GitApproval } from '../protocol';
import type { AccessTokens } from './access-tokens';
import type { ContainerIdentity } from './leases';

const TOOL = 'credential_access';

/** The calls a chat is asking about, in the order they are answered, or nothing when it cannot be told which the person saw. */
type AskedCall = { host: string; path: string } | undefined;
type Asked = AskedCall[] | 'unclear';

export interface GitApprovalParts {
  credentials: Pick<GitCredentials, 'find'>;
  tokens: Pick<AccessTokens, 'signGitApproval'>;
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
  /** By user and chat, with the container that asked. Only here: after a restart of this server the agent asks again. */
  private readonly pending = new Map<string, { asked: Asked; containerId: string }>();

  constructor(private readonly parts: GitApprovalParts) {}

  /**
   * Sees an event on its way from a container to the windows, and returns what the window is shown: a request for a git credential
   * without the description, so that the card says only what the call itself says.
   */
  takeEvent({ ownerId, containerId }: ContainerIdentity, channel: string, payload: unknown): unknown {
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
      const open = this.pending.get(key);
      const before = open?.containerId === containerId ? open.asked : undefined;
      // A second, different question before an answer: the person may be answering either, so neither is taken as approved.
      this.pending.set(key, { containerId, asked: before && JSON.stringify(before) !== JSON.stringify(asked) ? 'unclear' : asked });
    }

    return { ...found.payload, item: { ...item, event: { ...event, requests: requests.map((request) => request.shown) } } };
  }

  /** Sees a window's call on its way to a container, and signs what the person approved in it, for that container if it is the one that asked. */
  async takeCall(identity: ContainerIdentity, channel: string, args: readonly unknown[]): Promise<GitApproval[]> {
    const { ownerId, containerId } = identity;
    const [chatId, decisions] = args;
    if (channel !== 'agent:resume' || typeof chatId !== 'string' || !Array.isArray(decisions)) {
      return [];
    }

    const key = JSON.stringify([ownerId, chatId]);
    const question = this.pending.get(key);
    this.pending.delete(key);
    if (!question || question.asked === 'unclear' || question.containerId !== containerId) {
      return [];
    }

    const approvals: GitApproval[] = [];
    for (const [i, call] of question.asked.entries()) {
      const decision = decisions[i] as Decision | undefined;
      const wanted = approvedIn(call, decision);
      if (!call || !wanted) {
        continue;
      }

      const credential = await this.parts.credentials.find(ownerId, wanted.host, wanted.path);
      if (credential) {
        approvals.push({ chatId, credentialId: credential.id, token: await this.parts.tokens.signGitApproval({ ...identity, chatId }, credential.id) });
      }
    }

    return approvals;
  }
}
