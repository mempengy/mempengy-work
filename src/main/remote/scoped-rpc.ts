import type { ArtifactHit, ContentHit, EventChannel, FileHit, IpcEvents, ThreadItem, ThreadRow, WorkspaceTree } from '../../shared/ipc';
import { scopedEvents, scopedResults } from '../../../contrib/shared';
import { channelOf } from '../../shared/contrib';
import { decodePlaceId, encodePlaceId } from '../../shared/place-id';
import { scopeThread, scopeWorkspaceTree } from '../../shared/place-library';
import type { ChatSnapshot, LiveChat } from '../../shared/session';
import type { Attachment } from '../../shared/attachments';
import type { Queue } from '../../shared/queue';
import type { TState } from '../../shared/transcript';
import { instructionTarget, placeIdPositions } from '../../shared/place-rpc';

function unwrap(placeId: string, value: unknown): unknown {
  if (typeof value !== 'string') {
    return value;
  }

  const scoped = decodePlaceId(value);
  if (!scoped) {
    if (value) {
      throw new Error('Cannot use a local identifier on a cloud');
    }

    return value;
  }

  if (scoped.placeId !== placeId) {
    throw new Error('Cannot use an identifier from another cloud');
  }

  return scoped.id;
}

function scopeAttachments(placeId: string, attachments: Attachment[] | undefined): Attachment[] | undefined {
  return attachments?.map((attachment) => ({ ...attachment, id: encodePlaceId({ placeId, id: attachment.id }) }));
}

function scopeQueue(placeId: string, queue: Queue): Queue {
  return { ...queue, items: queue.items.map((item) => ({ ...item, attachments: scopeAttachments(placeId, item.attachments) ?? [] })) };
}

function scopeState(placeId: string, state: TState): TState {
  return {
    ...state,
    blocks: state.blocks.map((block) => (block.kind === 'user' ? { ...block, attachments: scopeAttachments(placeId, block.attachments) } : block)),
    ...(state.queue ? { queue: scopeQueue(placeId, state.queue) } : {}),
    ...(state.subs ? { subs: Object.fromEntries(Object.entries(state.subs).map(([id, sub]) => [id, scopeState(placeId, sub)])) } : {})
  };
}

/** Unwrap only documented identifier arguments; ordinary text is never rewritten. */
export function remoteArguments(placeId: string, channel: string, args: unknown[]): unknown[] {
  const positions = placeIdPositions(channel);
  const result = args.map((value, index) => (positions.includes(index) ? unwrap(placeId, value) : value));
  const target = instructionTarget(channel, args);
  if (target) {
    result[channel === 'instructions:project' ? 0 : 1] =
      target.kind === 'thread' ? { ...target, threadId: unwrap(placeId, target.threadId) } : { ...target, projectId: unwrap(placeId, target.projectId) };
  }

  if (channel === 'projects:update' && result[1] && typeof result[1] === 'object') {
    const patch = result[1] as Record<string, unknown>;
    result[1] = { ...patch, ...('workspaceId' in patch ? { workspaceId: unwrap(placeId, patch.workspaceId) } : {}) };
  }

  if ((channel === 'chat:submit' || channel === 'agent:send') && Array.isArray(result[2])) {
    result[2] = (result[2] as Attachment[]).map((attachment) => {
      const identity = decodePlaceId(attachment.id);
      if (!identity || identity.placeId !== placeId) {
        throw new Error('Attachments must belong to the same cloud as the chat');
      }

      return { ...attachment, id: identity.id };
    });
  }

  return result;
}

const isAbsent = (value: unknown) => value === null || value === undefined;

const workspaceChannels = new Set([
  'workspaces:list',
  'workspaces:create',
  'workspaces:rename',
  'workspaces:delete',
  'projects:create',
  'projects:update',
  'projects:delete'
]);

function scopeLibraryResult(placeId: string, channel: string, tree: WorkspaceTree) {
  const scoped = scopeWorkspaceTree(placeId, tree);
  if (channel === 'workspaces:create' || channel === 'projects:create') {
    const created = tree as WorkspaceTree & { createdId: string };

    return { ...scoped, createdId: encodePlaceId({ placeId, id: created.createdId }) };
  }

  return scoped;
}

/** Scope only known library objects, leaving messages, paths and provider IDs untouched. */
export function remoteResult(placeId: string, channel: string, value: unknown): unknown {
  if (isAbsent(value)) {
    return value;
  }

  if (workspaceChannels.has(channel)) {
    return scopeLibraryResult(placeId, channel, value as WorkspaceTree);
  }

  if (['threads:list', 'threads:titles'].includes(channel)) {
    return (value as ThreadRow[]).map((thread) => scopeThread(placeId, thread));
  }

  if (channel === 'threads:page') {
    const page = value as { rows: ThreadRow[]; more: boolean };

    return { ...page, rows: page.rows.map((thread) => scopeThread(placeId, thread)) };
  }

  if (['threads:create', 'threads:fork', 'threads:createSideChat'].includes(channel)) {
    return scopeThread(placeId, value as ThreadRow);
  }

  if (channel === 'sideChats:list') {
    return (value as { thread: ThreadRow }[]).map((entry) => ({ ...entry, thread: scopeThread(placeId, entry.thread) }));
  }

  const transform = scopedResults.get(channel);
  if (transform) {
    return transform(value, (id) => encodePlaceId({ placeId, id }));
  }

  if (channel === 'chat:attach') {
    return (value as LiveChat[]).map((chat) => ({ ...chat, threadId: encodePlaceId({ placeId, id: chat.threadId }) }));
  }

  if (channel === 'jobs:list') {
    return (value as IpcEvents['jobs:event']['job'][]).map((job) => ({
      ...job,
      id: encodePlaceId({ placeId, id: job.id }),
      threadId: encodePlaceId({ placeId, id: job.threadId })
    }));
  }

  if (channel.endsWith(':search')) {
    return scopeSearch(placeId, channel, value);
  }

  if (channel === 'attachments:add') {
    const attachment = value as Attachment;

    return { ...attachment, id: encodePlaceId({ placeId, id: attachment.id }) };
  }

  if (channel === 'threads:load') {
    return (value as ThreadItem[]).map((item) => (item.kind === 'user' ? { ...item, attachments: scopeAttachments(placeId, item.attachments) } : item));
  }

  if (channel === 'threads:rewind') {
    const result = value as { text: string; attachments?: Attachment[] };

    return { ...result, attachments: scopeAttachments(placeId, result.attachments) };
  }

  if (channel === 'chat:snapshot') {
    const snapshot = value as ChatSnapshot;

    return { ...snapshot, state: scopeState(placeId, snapshot.state) };
  }

  return value;
}

function scopeSearch(placeId: string, channel: string, value: unknown) {
  if (channel === 'threads:search' || channel === 'artifacts:search') {
    return (value as (ContentHit | ArtifactHit)[]).map((hit) => ({ ...hit, threadId: encodePlaceId({ placeId, id: hit.threadId }) }));
  }

  if (channel === 'files:search') {
    return (value as FileHit[]).map((hit) => ({
      ...hit,
      projectId: hit.projectId ? encodePlaceId({ placeId, id: hit.projectId }) : null,
      threadId: hit.threadId ? encodePlaceId({ placeId, id: hit.threadId }) : null
    }));
  }

  return value;
}

/** Scope the IDs in core events while leaving their message contents untouched. */
export function scopeRemoteEvent(placeId: string, channel: EventChannel, payload: unknown): unknown {
  if (channel === 'contrib:event') {
    const event = payload as IpcEvents['contrib:event'];

    const transform = scopedEvents.get(channelOf(event.feature, event.name));

    return transform ? { ...event, payload: transform(event.payload, (id) => encodePlaceId({ placeId, id })) } : event;
  }

  if (channel === 'chat:delta') {
    const event = payload as IpcEvents['chat:delta'];
    let item = event.item;
    if (item.kind === 'user') {
      item = { ...item, attachments: scopeAttachments(placeId, item.attachments) };
    } else if (item.kind === 'queue') {
      item = { ...item, queue: scopeQueue(placeId, item.queue) };
    } else if (item.kind === 'reset') {
      item = { ...item, state: scopeState(placeId, item.state) };
    }

    return { ...event, item, threadId: encodePlaceId({ placeId, id: event.threadId }) };
  }

  if (channel === 'mcp:waiting') {
    const event = payload as IpcEvents['mcp:waiting'];

    return { ...event, threadId: encodePlaceId({ placeId, id: event.threadId }) };
  }

  if (channel === 'artifact:saved') {
    const event = payload as IpcEvents['artifact:saved'];

    return { ...event, threadId: encodePlaceId({ placeId, id: event.threadId }) };
  }

  if (channel === 'jobs:event') {
    const event = payload as IpcEvents['jobs:event'];

    return {
      ...event,
      job: { ...event.job, id: encodePlaceId({ placeId, id: event.job.id }), threadId: encodePlaceId({ placeId, id: event.job.threadId }) }
    };
  }

  return payload;
}
