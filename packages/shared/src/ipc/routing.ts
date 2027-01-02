/**
 * How each core channel reaches a host. Every channel has an entry, so adding one without saying where it goes does not compile.
 * Features say the same about their own channels in their contract (`contrib/shared.ts`).
 */
import type { Attachment } from '../attachments';
import type { AgentEvent } from '../events';
import type { Queue } from '../queue';
import type { ChatSnapshot, LiveChat } from '../session';
import type { TState } from '../transcript';
import { scopeThreadWith, scopeTreeWith } from '../place-library';
import type { Channel, ContentHit, ArtifactHit, FileHit, IpcEvents, ThreadItem, ThreadRow, WorkspaceTree } from './index';

/** Where in the arguments an identifier sits: argument index, then keys or array positions inside it. */
export type IdPath = readonly (string | number)[];
export type ScopeId = (id: string) => string;
/** Feature-owned chat content is opaque to core routing. */
export type ScopeChatBody = (feature: string, name: string, body: Record<string, unknown>, scope: ScopeId) => Record<string, unknown>;

export interface ChannelRouting {
  /**
   * `byId`: the host that owns the identifiers in the arguments (or the one asked for by name); `currentHost`: the same, and the
   * host the user is on when there is none; `localOnly`: never leaves this computer.
   */
  destination: 'byId' | 'currentHost' | 'localOnly';
  /** Positions of arguments that are identifiers. */
  ids?: readonly number[];
  /** Identifiers inside an argument, found by looking at the arguments. */
  nestedIds?: (args: readonly unknown[]) => IdPath[];
  /** Gives the identifiers in what a host returns the host's scope. */
  result?: (value: unknown, scope: ScopeId, scopeChatBody?: ScopeChatBody) => unknown;
  /** The other windows are told the library or the settings changed. */
  changes?: 'library' | 'settings';
  /** The call can make the host use a model, so a person's lent key travels with it (`RpcRequest.lend`) and lives until the chat's turn ends. */
  usesModel?: true;
}

const scopeOptional = (scope: ScopeId, id: string | null | undefined) => (id ? scope(id) : id);

export function scopeAttachments(scope: ScopeId, attachments: Attachment[] | undefined): Attachment[] | undefined {
  return attachments?.map((attachment) => ({ ...attachment, id: scope(attachment.id) }));
}

export function scopeQueue(scope: ScopeId, queue: Queue): Queue {
  return { ...queue, items: queue.items.map((item) => ({ ...item, attachments: scopeAttachments(scope, item.attachments) ?? [] })) };
}

export function scopeChatEvent(scope: ScopeId, event: AgentEvent, scopeChatBody?: ScopeChatBody): AgentEvent {
  return event.type === 'feature' && scopeChatBody ? { ...event, body: scopeChatBody(event.feature, event.name, event.body, scope) } : event;
}

export function scopeState(scope: ScopeId, state: TState, scopeChatBody?: ScopeChatBody): TState {
  return {
    ...state,
    blocks: state.blocks.map((block) => {
      if (block.kind === 'user') {
        return { ...block, attachments: scopeAttachments(scope, block.attachments) };
      }

      return block.kind === 'feature' && scopeChatBody ? { ...block, body: scopeChatBody(block.feature, block.name, block.body, scope) } : block;
    }),
    ...(state.queue ? { queue: scopeQueue(scope, state.queue) } : {}),
    ...(state.subs ? { subs: Object.fromEntries(Object.entries(state.subs).map(([id, sub]) => [id, scopeState(scope, sub, scopeChatBody)])) } : {})
  };
}

const scopeTreeResult = (value: unknown, scope: ScopeId) => scopeTreeWith(scope, value as WorkspaceTree);

const scopeCreatedTreeResult = (value: unknown, scope: ScopeId) => {
  const created = value as WorkspaceTree & { createdId: string };

  return { ...scopeTreeWith(scope, created), createdId: scope(created.createdId) };
};

const scopeThreadsResult = (value: unknown, scope: ScopeId) => (value as ThreadRow[]).map((thread) => scopeThreadWith(scope, thread));

const scopeThreadResult = (value: unknown, scope: ScopeId) => scopeThreadWith(scope, value as ThreadRow);

const scopeThreadPageResult = (value: unknown, scope: ScopeId) => {
  const page = value as { rows: ThreadRow[]; more: boolean };

  return { ...page, rows: page.rows.map((thread) => scopeThreadWith(scope, thread)) };
};

const scopeSideChatsResult = (value: unknown, scope: ScopeId) =>
  (value as { thread: ThreadRow }[]).map((entry) => ({ ...entry, thread: scopeThreadWith(scope, entry.thread) }));

const scopeLiveChatsResult = (value: unknown, scope: ScopeId) => (value as LiveChat[]).map((chat) => ({ ...chat, threadId: scope(chat.threadId) }));

const scopeJobsResult = (value: unknown, scope: ScopeId) =>
  (value as IpcEvents['jobs:event']['job'][]).map((job) => ({ ...job, id: scope(job.id), threadId: scope(job.threadId) }));

const scopeContentHitsResult = (value: unknown, scope: ScopeId) =>
  (value as (ContentHit | ArtifactHit)[]).map((hit) => ({ ...hit, threadId: scope(hit.threadId) }));

const scopeFileHitsResult = (value: unknown, scope: ScopeId) =>
  (value as FileHit[]).map((hit) => ({ ...hit, projectId: scopeOptional(scope, hit.projectId) ?? null, threadId: scopeOptional(scope, hit.threadId) ?? null }));

const scopeAttachmentResult = (value: unknown, scope: ScopeId) => ({ ...(value as Attachment), id: scope((value as Attachment).id) });

const scopeItemsResult = (value: unknown, scope: ScopeId, scopeChatBody?: ScopeChatBody) =>
  (value as ThreadItem[]).map((item) =>
    item.kind === 'user'
      ? { ...item, attachments: scopeAttachments(scope, item.attachments) }
      : { ...item, event: scopeChatEvent(scope, item.event, scopeChatBody) }
  );

const scopeRewindResult = (value: unknown, scope: ScopeId) => {
  const result = value as { text: string; attachments?: Attachment[] };

  return { ...result, attachments: scopeAttachments(scope, result.attachments) };
};

const scopeSnapshotResult = (value: unknown, scope: ScopeId, scopeChatBody?: ScopeChatBody) => {
  const snapshot = value as ChatSnapshot;

  return { ...snapshot, state: scopeState(scope, snapshot.state, scopeChatBody) };
};

/** The target of an instructions call names the chat or the project that owns it. */
const instructionsTargetPaths =
  (index: number) =>
  (args: readonly unknown[]): IdPath[] => {
    const target = args[index] as { kind?: string; threadId?: unknown; projectId?: unknown } | undefined;
    if (target?.kind === 'thread' && typeof target.threadId === 'string' && target.threadId) {
      return [[index, 'threadId']];
    }

    if (target?.kind === 'project' && typeof target.projectId === 'string' && target.projectId) {
      return [[index, 'projectId']];
    }

    throw new Error('Missing instructions target');
  };

/** Moving a project to another workspace names a workspace in the patch. */
const projectPatchPaths = (args: readonly unknown[]): IdPath[] => {
  const patch = args[1];

  return patch && typeof patch === 'object' && 'workspaceId' in patch ? [[1, 'workspaceId']] : [];
};

/** A message's attachments must belong to the chat's host. */
const attachmentPaths = (args: readonly unknown[]): IdPath[] => (Array.isArray(args[2]) ? args[2].map((_, index) => [2, index, 'id']) : []);

export const coreRouting: { [Name in Channel]: ChannelRouting } = {
  'agent:answer': { destination: 'byId', ids: [0], usesModel: true },
  'agent:compact': { destination: 'byId', ids: [0], usesModel: true },
  'agent:resumeLost': { destination: 'byId', ids: [0], usesModel: true },
  'agent:resume': { destination: 'byId', ids: [0], usesModel: true },
  'agent:send': { destination: 'byId', ids: [0], nestedIds: attachmentPaths, usesModel: true },
  'agent:stop': { destination: 'byId', ids: [0] },
  'app:environment': { destination: 'localOnly' },
  'app:takeOpenRequest': { destination: 'localOnly' },
  'artifacts:blank': { destination: 'byId' },
  'artifacts:delete': { destination: 'byId', ids: [0] },
  'artifacts:exportDocx': { destination: 'byId', ids: [0] },
  'artifacts:exportPdf': { destination: 'byId', ids: [0] },
  'artifacts:get': { destination: 'byId', ids: [0] },
  'artifacts:getBytes': { destination: 'byId', ids: [0] },
  'artifacts:holdCursor': { destination: 'byId', ids: [0] },
  'artifacts:list': { destination: 'byId', ids: [0] },
  'artifacts:new': { destination: 'byId', ids: [0] },
  'artifacts:rename': { destination: 'byId', ids: [0] },
  'artifacts:restore': { destination: 'byId', ids: [0] },
  'artifacts:save': { destination: 'byId', ids: [0] },
  'artifacts:saveBlocks': { destination: 'byId', ids: [0] },
  'artifacts:saveBytes': { destination: 'byId', ids: [0] },
  'artifacts:search': { destination: 'byId', result: scopeContentHitsResult },
  'artifacts:versions': { destination: 'byId', ids: [0] },
  'attachments:add': { destination: 'byId', result: scopeAttachmentResult },
  'attachments:data': { destination: 'byId', ids: [0] },
  'attachments:remove': { destination: 'byId', ids: [0] },
  'capture:choose': { destination: 'localOnly' },
  'chat:attach': { destination: 'byId', result: scopeLiveChatsResult },
  'chat:snapshot': { destination: 'byId', ids: [0], result: scopeSnapshotResult },
  'chat:submit': { destination: 'byId', ids: [0], nestedIds: attachmentPaths, usesModel: true },
  'cli:install': { destination: 'localOnly' },
  'cli:status': { destination: 'localOnly' },
  'cli:uninstall': { destination: 'localOnly' },
  'comments:add': { destination: 'byId', ids: [0], usesModel: true },
  'comments:anchor': { destination: 'byId', ids: [0] },
  'comments:ask': { destination: 'byId', ids: [0], usesModel: true },
  'comments:delete': { destination: 'byId', ids: [0] },
  'comments:list': { destination: 'byId', ids: [0] },
  'comments:pin': { destination: 'byId', ids: [0] },
  'comments:reply': { destination: 'byId', ids: [0], usesModel: true },
  'comments:resolve': { destination: 'byId', ids: [0] },
  'data:cancel': { destination: 'localOnly' },
  'data:clear': { destination: 'localOnly' },
  'data:export': { destination: 'localOnly' },
  'data:import': { destination: 'localOnly' },
  'data:importPick': { destination: 'localOnly' },
  'data:reset': { destination: 'localOnly' },
  'data:status': { destination: 'localOnly' },
  'data:usage': { destination: 'localOnly' },
  'files:changes': { destination: 'byId', ids: [0] },
  'files:delete': { destination: 'byId', ids: [1] },
  'files:open': { destination: 'byId', ids: [1] },
  'files:read': { destination: 'byId', ids: [1] },
  'files:reveal': { destination: 'byId', ids: [1] },
  'files:search': { destination: 'byId', ids: [2], result: scopeFileHitsResult },
  'files:tree': { destination: 'byId', ids: [0] },
  'files:turnChange': { destination: 'byId', ids: [0] },
  'files:upload': { destination: 'byId', ids: [2] },
  'folder:details': { destination: 'byId', ids: [0] },
  'folder:openIn': { destination: 'byId', ids: [0] },
  'folder:openRepository': { destination: 'byId', ids: [0] },
  'folder:reveal': { destination: 'byId', ids: [0] },
  'git:changes': { destination: 'byId', ids: [0] },
  'git:state': { destination: 'byId', ids: [0] },
  'instructions:draft': { destination: 'currentHost', ids: [0] },
  'instructions:project': { destination: 'currentHost', nestedIds: instructionsTargetPaths(0) },
  'instructions:saveProject': { destination: 'currentHost', nestedIds: instructionsTargetPaths(1) },
  'instructions:setGlobal': { destination: 'currentHost', changes: 'settings' },
  'jobs:clear': { destination: 'byId', ids: [0] },
  'jobs:kill': { destination: 'byId', ids: [0] },
  'jobs:list': { destination: 'byId', ids: [0], result: scopeJobsResult },
  'jobs:output': { destination: 'byId', ids: [0] },
  'mcp:add': { destination: 'currentHost' },
  'mcp:cancelsignin': { destination: 'currentHost' },
  'mcp:configured': { destination: 'currentHost' },
  'mcp:list': { destination: 'currentHost' },
  'mcp:pending': { destination: 'currentHost', ids: [0] },
  'mcp:reload': { destination: 'currentHost' },
  'mcp:remove': { destination: 'currentHost' },
  'mcp:signin': { destination: 'currentHost' },
  'mcp:signout': { destination: 'currentHost' },
  'places:connect': { destination: 'localOnly' },
  'places:invoke': { destination: 'localOnly' },
  'places:libraries': { destination: 'localOnly' },
  'places:library': { destination: 'localOnly' },
  'places:list': { destination: 'localOnly' },
  'places:localProviders': { destination: 'localOnly' },
  'places:remove': { destination: 'localOnly' },
  'places:getBridgeCapabilities': { destination: 'localOnly' },
  'places:setBridgeCapabilities': { destination: 'localOnly' },
  'places:getThreadBridgeCapabilities': { destination: 'localOnly' },
  'places:setThreadBridgeCapabilities': { destination: 'localOnly' },
  'places:shareKey': { destination: 'localOnly' },
  'plugins:addMarketplace': { destination: 'currentHost' },
  'plugins:discard': { destination: 'currentHost' },
  'plugins:inspect': { destination: 'currentHost' },
  'plugins:install': { destination: 'currentHost' },
  'plugins:refreshMarketplace': { destination: 'currentHost' },
  'plugins:removeMarketplace': { destination: 'currentHost' },
  'plugins:staged': { destination: 'currentHost' },
  'plugins:state': { destination: 'currentHost' },
  'plugins:toggle': { destination: 'currentHost' },
  'plugins:uninstall': { destination: 'currentHost' },
  'profile:set': { destination: 'currentHost', changes: 'settings' },
  'projects:activate': { destination: 'byId', ids: [0] },
  'projects:create': { destination: 'byId', ids: [0], result: scopeCreatedTreeResult, changes: 'library' },
  'projects:delete': { destination: 'byId', ids: [0], result: scopeTreeResult, changes: 'library' },
  'projects:missingFolders': { destination: 'byId', ids: [0] },
  'projects:pickFolder': { destination: 'localOnly' },
  'projects:update': { destination: 'byId', ids: [0], nestedIds: projectPatchPaths, result: scopeTreeResult, changes: 'library' },
  'providers:addCustom': { destination: 'localOnly', changes: 'settings' },
  'providers:cancelDeviceAuth': { destination: 'currentHost' },
  'providers:openAuthUrl': { destination: 'currentHost' },
  'providers:removeCustom': { destination: 'currentHost', changes: 'settings' },
  'providers:startDeviceAuth': { destination: 'currentHost' },
  'providers:usage': { destination: 'currentHost' },
  'queue:clear': { destination: 'byId', ids: [0] },
  'queue:release': { destination: 'byId', ids: [0], usesModel: true },
  'queue:remove': { destination: 'byId', ids: [0] },
  'queue:resume': { destination: 'byId', ids: [0], usesModel: true },
  'queue:sendNow': { destination: 'byId', ids: [0], usesModel: true },
  'settings:clearKey': { destination: 'currentHost', changes: 'settings' },
  'settings:connectOllama': { destination: 'currentHost', changes: 'settings' },
  'settings:finishOnboarding': { destination: 'currentHost', changes: 'settings' },
  'settings:get': { destination: 'currentHost' },
  'settings:restartOnboarding': { destination: 'currentHost' },
  'settings:selectModelVariant': { destination: 'currentHost', changes: 'settings' },
  'settings:setContextLimit': { destination: 'currentHost', changes: 'settings' },
  'settings:setKey': { destination: 'localOnly', changes: 'settings' },
  'settings:setVariant': { destination: 'currentHost', changes: 'settings' },
  'settings:update': { destination: 'currentHost', changes: 'settings' },
  'sideChats:list': { destination: 'byId', ids: [0], result: scopeSideChatsResult },
  'skills:create': { destination: 'currentHost' },
  'skills:discardGithub': { destination: 'currentHost' },
  'skills:import': { destination: 'currentHost' },
  'skills:importFile': { destination: 'currentHost' },
  'skills:installGithub': { destination: 'currentHost' },
  'skills:list': { destination: 'currentHost', ids: [0] },
  'skills:previewGithub': { destination: 'currentHost' },
  'skills:read': { destination: 'currentHost' },
  'skills:remove': { destination: 'currentHost' },
  'skills:reveal': { destination: 'currentHost' },
  'skills:save': { destination: 'currentHost' },
  'skills:stagedGithub': { destination: 'currentHost' },
  'skills:toggle': { destination: 'currentHost' },
  'subagent:steer': { destination: 'byId', ids: [0] },
  'threads:create': { destination: 'byId', ids: [1, 2], result: scopeThreadResult, changes: 'library' },
  'threads:createSideChat': { destination: 'byId', ids: [0], result: scopeThreadResult, changes: 'library' },
  'threads:delete': { destination: 'byId', ids: [0], changes: 'library' },
  'threads:environment': { destination: 'byId', ids: [0] },
  'threads:export': { destination: 'byId', ids: [0] },
  'threads:exportMarkdown': { destination: 'byId', ids: [0] },
  'threads:fork': { destination: 'byId', ids: [0], result: scopeThreadResult, changes: 'library' },
  'threads:list': { destination: 'byId', result: scopeThreadsResult },
  'threads:load': { destination: 'byId', ids: [0], result: scopeItemsResult },
  'threads:move': { destination: 'byId', ids: [0, 1], changes: 'library' },
  'threads:moveWorkspace': { destination: 'byId', ids: [0, 1], changes: 'library' },
  'threads:page': { destination: 'byId', result: scopeThreadPageResult },
  'threads:rename': { destination: 'byId', ids: [0], changes: 'library' },
  'threads:rewind': { destination: 'byId', ids: [0], result: scopeRewindResult, changes: 'library' },
  'threads:rewindPreview': { destination: 'byId', ids: [0] },
  'threads:search': { destination: 'byId', result: scopeContentHitsResult },
  'threads:setMode': { destination: 'byId', ids: [0], changes: 'library' },
  'threads:setPermission': { destination: 'byId', ids: [0], changes: 'library' },
  'threads:setPlan': { destination: 'byId', ids: [0], changes: 'library' },
  'threads:setSandbox': { destination: 'byId', ids: [0], changes: 'library' },
  'threads:titles': { destination: 'byId', result: scopeThreadsResult },
  'tunnels:close': { destination: 'localOnly' },
  'tunnels:list': { destination: 'localOnly' },
  'tunnels:open': { destination: 'localOnly' },
  'gitHosting:view': { destination: 'currentHost' },
  'gitHosting:addServer': { destination: 'currentHost' },
  'gitHosting:removeServer': { destination: 'currentHost' },
  'gitHosting:addAccount': { destination: 'currentHost' },
  'gitHosting:updateAccount': { destination: 'currentHost' },
  'gitHosting:removeAccount': { destination: 'currentHost' },
  'gitHosting:setAutoApproved': { destination: 'currentHost' },
  'gitHosting:verify': { destination: 'currentHost' },
  'gitHosting:startOAuth': { destination: 'currentHost' },
  'gitHosting:cancelOAuth': { destination: 'currentHost' },
  'gitHosting:listRepos': { destination: 'currentHost' },
  'usage:chat': { destination: 'currentHost', ids: [0] },
  'usage:daily': { destination: 'currentHost' },
  'windows:close': { destination: 'localOnly' },
  'windows:id': { destination: 'localOnly' },
  'windows:paneMovedOut': { destination: 'localOnly' },
  'windows:setDragActive': { destination: 'localOnly' },
  'windows:tearOut': { destination: 'localOnly' },
  'workspace:pick': { destination: 'localOnly' },
  'workspace:set': { destination: 'localOnly' },
  'workspaces:create': { destination: 'byId', result: scopeCreatedTreeResult, changes: 'library' },
  'workspaces:delete': { destination: 'byId', ids: [0], result: scopeTreeResult, changes: 'library' },
  'workspaces:list': { destination: 'byId', result: scopeTreeResult },
  'workspaces:rename': { destination: 'byId', ids: [0], result: scopeTreeResult, changes: 'library' }
};
