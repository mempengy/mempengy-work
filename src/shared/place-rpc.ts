import { scopedChannels } from '../../contrib/shared';
import type { InstructionsTarget } from './ipc/settings-channels';
import { decodePlaceId } from './place-id';

/** Positions containing host-scoped IDs. Values outside these positions are user content. */
const ID_ARGUMENTS: Record<string, readonly number[]> = {
  'mcp:pending': [0],
  'skills:list': [0],
  'usage:chat': [0],
  'instructions:draft': [0],
  'projects:create': [0],
  'projects:update': [0],
  'projects:delete': [0],
  'projects:activate': [0],
  'projects:missingFolders': [0],
  'workspaces:rename': [0],
  'workspaces:delete': [0],
  'threads:create': [1, 2],
  'threads:move': [0, 1],
  'threads:moveWorkspace': [0, 1],
  'files:read': [1],
  'files:upload': [2],
  'files:open': [1],
  'files:reveal': [1],
  'files:delete': [1],
  'files:search': [2],
  'jobs:output': [0],
  'jobs:kill': [0],
  'attachments:data': [0],
  'attachments:remove': [0]
};

const THREAD_FIRST_PREFIXES = ['agent:', 'chat:', 'comments:', 'artifacts:', 'queue:', 'subagent:', 'folder:', 'sideChats:', 'git:'];
const THREAD_FIRST_FILES = new Set(['files:tree', 'files:changes', 'files:turnChange', 'jobs:list', 'jobs:clear']);
const THREAD_FIRST_EXCEPTIONS = new Set(['chat:attach', 'artifacts:blank', 'artifacts:search']);

export function placeIdPositions(channel: string): readonly number[] {
  return (
    scopedChannels.get(channel) ??
    ID_ARGUMENTS[channel] ??
    ((channel.startsWith('threads:') && !['threads:list', 'threads:page', 'threads:titles', 'threads:search'].includes(channel)) ||
    (THREAD_FIRST_PREFIXES.some((prefix) => channel.startsWith(prefix)) && !THREAD_FIRST_EXCEPTIONS.has(channel)) ||
    THREAD_FIRST_FILES.has(channel)
      ? [0]
      : [])
  );
}

export function instructionTarget(channel: string, args: readonly unknown[]) {
  if (channel !== 'instructions:project' && channel !== 'instructions:saveProject') {
    return undefined;
  }

  const target = args[channel === 'instructions:project' ? 0 : 1] as InstructionsTarget | undefined;
  if (target?.kind === 'thread' && typeof target.threadId === 'string' && target.threadId) {
    return target;
  }

  if (target?.kind === 'project' && typeof target.projectId === 'string' && target.projectId) {
    return target;
  }

  throw new Error('Missing instructions target');
}

/** Select a destination without inspecting text or silently mixing local and remote IDs. */
export function placeForCall(channel: string, args: readonly unknown[], fallback?: string | null): string | null | undefined {
  const ids = placeIdPositions(channel)
    .map((index) => args[index])
    .filter((value): value is string => typeof value === 'string' && value.length > 0);
  const target = instructionTarget(channel, args);
  if (target) {
    ids.push(target.kind === 'thread' ? target.threadId : target.projectId);
  }

  if (channel === 'projects:update' && args[1] && typeof args[1] === 'object') {
    const workspaceId = (args[1] as { workspaceId?: unknown }).workspaceId;
    if (typeof workspaceId === 'string' && workspaceId) {
      ids.push(workspaceId);
    }
  }

  const places = new Set(ids.map((id) => decodePlaceId(id)?.placeId ?? null));
  if (places.size > 1) {
    throw new Error('Cannot mix places in one operation');
  }

  return places.size ? (places.values().next().value ?? null) : fallback;
}
