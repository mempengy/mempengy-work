/** What the main process tells the windows without being asked. The counterpart of `IpcInvoke`: main sends through `push.ts`, a window listens with `window.pengy.on`. */
import type { RpcResponse } from '../transport';
import type { CONTRIB_EVENT, ContribEvent } from '../contrib';
import type { ProviderAuthState, ProviderUsage } from '../provider';
import type { ChatDelta } from '../session';
import type { TunnelInfo } from './app-channels';
import type { JobEvent } from './chats';
import type { DataProgress } from './data';
import type { GitOAuthFlowEvent } from './settings';

export interface IpcEvents {
  'mcp:waiting': { threadId: string; name: string; waiting: boolean };
  'places:changed': { openPlaceId?: string } | null;
  'places:status': { placeId: string; status: 'connected' | 'disconnected' | 'sign-in-required' };
  'places:event': { placeId: string; channel: EventChannel; payload: unknown };
  /** Active loopback tunnels changed on this Desktop instance. */
  'tunnels:changed': TunnelInfo[];
  /** A folder is waiting: take it with `app:takeOpenRequest`. */
  'app:openRequested': null;
  /** Asks a web client to open an external HTTPS URL (such as an OAuth sign-in page) in a new browser tab. */
  'app:openExternal': string;
  /** The answer to a call that took too long to hold its request (`LATE_ANSWER_HEADER`). */
  'rpc:answer': { id: string; response: RpcResponse };
  /** Changes to any chat, in order. Call `chat:attach` once listening. */
  'chat:delta': ChatDelta;
  /** Browser tab changes, including tabs the agent opens or closes. */
  /** Background job changes. */
  'jobs:event': JobEvent;
  /** Progress of an export or import. */
  'data:progress': DataProgress;
  /** What is left of a provider's usage limits. */
  'providers:usage': ProviderUsage;
  /** Where a provider's device-code sign-in stands. */
  'providers:authState': ProviderAuthState;
  /** Progress or completion of a git provider OAuth sign-in flow. */
  'gitCredentials:authFlow': GitOAuthFlowEvent;
  /** Saved git credentials changed on this host: refresh lists and status pills. */
  'gitCredentials:changed': null;
  /** Broadcast while a conversation drag is in flight so windows freeze native views under drop overlays. */
  'drag:active': boolean;
  /** Another window changed the chats, projects or workspaces: list them again. */
  'library:changed': null;
  /** Another window saved a document: an editor showing it here shows the save. */
  'artifact:saved': { threadId: string; docId: number };
  /** Another window changed the settings: read them again. */
  'settings:changed': null;
  /** Built-in marketplace downloads finished after the Plugins page opened. */
  'plugins:marketplacesAdded': null;
  /** Tells a source window to remove a pane after it was moved to another window or torn out. */
  'pane:close': { paneId: string };
  /** Every `contrib/` feature's events (see `onContribEvent`). */
  [CONTRIB_EVENT]: ContribEvent;
}

export type EventChannel = keyof IpcEvents;

/** Which host an event came from: `null` is this computer. */
export interface EventOrigin {
  placeId: string | null;
}
