/**
 * How a first-party feature joins the app. The huddle is one: it ships with the app, owns tables and handlers, signs documents as its
 * members and holds claims on them, which a `contrib/` feature may not. The boot code knows this interface and the list in
 * `first-party-features.ts`, and never a feature by name.
 *
 * Every part is optional. Where the app has room for only one of something (who signed a document, the agent's extension) at most
 * one feature may provide it, and `joinFirstParty` refuses two.
 */
import type { StructuredToolInterface } from '@langchain/core/tools';
import type { Actor } from '../shared/actor';
import type { AgentExtension } from './agent/extension';
import type { ClaimAccess } from './agent/tools/artifact-session';
import type { ArtifactStore } from './artifacts';
import type { Changed } from './changes';
import type { CommentStore } from './comments';
import type { EventBus } from './event-bus';
import type { FeatureIpc } from './contrib-host/types';
import type { RunHooks } from './run-hooks';
import type { RunCoordinator } from './runs';
import type { SessionStore } from './sessions';
import type { ThreadHooks } from './thread-hooks';
import type { UsageStore } from './usage';

/** What exists only once the run coordinator does: it starts runs, so a feature that starts them is made in two steps. */
export interface FirstPartyStartDeps {
  artifacts: ArtifactStore;
  comments: CommentStore;
  runs: RunCoordinator;
  sessions: SessionStore;
  usage: UsageStore;
}

export interface FirstPartyFeature {
  id: string;
  /** Who a chat's writes to documents are signed by. */
  actorOf?: (threadId: string) => Actor;
  /** Who can be named in a chat's documents and comments. */
  people?: ArtifactStore['people'];
  /** Claims on documents' parts, enforced on every agent write. */
  claiming?: ClaimAccess;
  /** Says when something the feature's tools or hooks depend on changed, so the agents already built are dropped. */
  changed?: Changed;
  /** Read every time an agent is built. */
  tools?: () => StructuredToolInterface[];
  hooks?: RunHooks;
  agentExtension?: AgentExtension;
  threadHooks?: ThreadHooks;
  /** The id of the window of another app that a chat is working in right now, for the screen capture it may be given. */
  workingWindowId?: () => number | undefined;
  /** The page of a browser tab a chat is working in right now, and of no other, for the screen capture it may be given. */
  workingTabFrame?: (tabId: string) => unknown;
  /** The folder a chat works in when it is not its project's own (a git worktree, say), or null. */
  workspaceOf?: (threadId: string) => string | null;
  /** Whether a name is taken by something of the feature, so the user cannot take it for their persona. */
  isReservedName?: (name: string) => boolean;
  /** What the feature says about a chat it made, in a few words, for the tools that list and read chats. */
  describeChat?: (threadId: string) => string | undefined;
  /** Called once at boot, with the bus the core says what happened on. */
  listen?: (bus: EventBus) => void;
  /** Called once the run coordinator exists. Returns the handlers for the feature's channels. */
  start?: (deps: FirstPartyStartDeps) => FeatureIpc | undefined;
}

/** The one feature that provides a part, undefined when none does. */
function onlyOne(features: readonly FirstPartyFeature[], part: keyof FirstPartyFeature): FirstPartyFeature | undefined {
  const providers = features.filter((feature) => feature[part] !== undefined);
  if (providers.length > 1) {
    throw new Error(`Only one feature may provide "${part}", and ${providers.map((feature) => feature.id).join(' and ')} both do.`);
  }

  return providers[0] as FirstPartyFeature | undefined;
}

/**
 * What several features add to every agent, as one. Notes and guards add up, a card that waits on the user is waited for if any feature says so, refusals come from the first feature that has one, and
 * only one feature may keep tools for chats with a role.
 */
export function joinExtensions(extensions: readonly AgentExtension[]): AgentExtension | undefined {
  if (!extensions.length) {
    return undefined;
  }

  const roleOnly = extensions.flatMap((extension) => (extension.roleOnlyTools ? [extension.roleOnlyTools] : []));
  if (roleOnly.length > 1) {
    throw new Error('Only one feature may provide "roleOnlyTools".');
  }

  return {
    promptNote: (toolNames) => extensions.map((extension) => extension.promptNote?.(toolNames) ?? '').join(''),
    aboutUser: () =>
      extensions
        .map((extension) => extension.aboutUser?.() ?? '')
        .filter(Boolean)
        .join('\n\n'),
    promptNoteInEveryMode: (toolNames) => extensions.map((extension) => extension.promptNoteInEveryMode?.(toolNames) ?? '').join(''),
    nudges: (toolNames) => extensions.flatMap((extension) => extension.nudges?.(toolNames) ?? []),
    middleware: (toolNames) => extensions.flatMap((extension) => extension.middleware?.(toolNames) ?? []),
    ...(roleOnly[0] ? { roleOnlyTools: roleOnly[0] } : {}),
    refusalFor: (threadId) => extensions.map((extension) => extension.refusalFor?.(threadId)).find(Boolean),
    isSureToFail: (threadId, call) => extensions.some((extension) => extension.isSureToFail?.(threadId, call)),
    awaitsAnswer: (call) => extensions.some((extension) => extension.awaitsAnswer?.(call))
  };
}

/** The first-party features as the boot code uses them. */
export function joinFirstParty(features: readonly FirstPartyFeature[]) {
  const single = <Part extends 'actorOf' | 'people' | 'claiming'>(part: Part) => onlyOne(features, part)?.[part] as FirstPartyFeature[Part];
  const actorOf = single('actorOf');

  return {
    /** A chat's writes are the persona's unless a feature says otherwise. */
    actorOf: (threadId: string): Actor => actorOf?.(threadId) ?? 'persona',
    people: single('people'),
    claiming: single('claiming'),
    agentExtension: joinExtensions(features.flatMap((feature) => (feature.agentExtension ? [feature.agentExtension] : []))),
    changed: features.flatMap((feature) => (feature.changed ? [feature.changed] : [])),
    tools: () => features.flatMap((feature) => feature.tools?.() ?? []),
    hooks: features.flatMap((feature) => (feature.hooks ? [feature.hooks] : [])),
    threadHooks: features.flatMap((feature) => (feature.threadHooks ? [feature.threadHooks] : [])),
    workspaceOf: (threadId: string): string | null => features.map((feature) => feature.workspaceOf?.(threadId) ?? null).find(Boolean) ?? null,
    workingTabFrame: (tabId: string): unknown => features.map((feature) => feature.workingTabFrame?.(tabId)).find((frame) => frame !== undefined),
    workingWindowId: (): number | undefined => features.map((feature) => feature.workingWindowId?.()).find((id) => id !== undefined),
    isReservedName: (name: string) => features.some((feature) => feature.isReservedName?.(name)),
    describeChat: (threadId: string) => features.map((feature) => feature.describeChat?.(threadId)).find(Boolean),
    listen: (bus: EventBus) => features.forEach((feature) => feature.listen?.(bus)),
    start: (deps: FirstPartyStartDeps): FeatureIpc[] => features.flatMap((feature) => feature.start?.(deps) ?? [])
  };
}

export type FirstParty = ReturnType<typeof joinFirstParty>;
