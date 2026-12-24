/** What the main process tells the windows without being asked. The counterpart of `IpcInvoke`: main sends through `push.ts`, a window listens with `window.pengy.on`. */
import type { CONTRIB_EVENT, ContribEvent } from '../contrib';
import type { OfficeLiveRequest } from '../office';
import type { ComputerSessionState } from '../computer';
import type { ProviderAuthState, ProviderUsage } from '../provider';
import type { ChatDelta } from '../session';
import type { BrowserEvent } from './browser';
import type { JobEvent } from './chats';
import type { DataProgress } from './data';

export interface IpcEvents {
  /** A folder is waiting: take it with `app:takeOpenRequest`. */
  'app:openRequested': null;
  /** Changes to any chat, in order. Call `chat:attach` once listening. */
  'chat:delta': ChatDelta;
  /** Browser tab changes, including tabs the agent opens or closes. */
  'browser:event': BrowserEvent;
  /** Requests from the agent's tools to the open Office editor; answer with `office:liveReply`. */
  'office:live': OfficeLiveRequest;
  /** Which chat holds the computer and the window it is working in, or null once it lets go. */
  'computer:session': ComputerSessionState | null;
  /** Background job changes. */
  'jobs:event': JobEvent;
  /** Progress of an export or import. */
  'data:progress': DataProgress;
  /** What is left of a provider's usage limits. */
  'providers:usage': ProviderUsage;
  /** Where a provider's device-code sign-in stands. */
  'providers:authState': ProviderAuthState;
  /** Broadcast while a conversation drag is in flight so windows freeze native browser views under drop overlays. */
  'drag:active': boolean;
  /** Another window changed the chats, projects or workspaces: list them again. */
  'library:changed': null;
  /** Another window saved a document: an editor showing it here shows the save. */
  'artifact:saved': { threadId: string; docId: number };
  /** Another window changed the settings: read them again. */
  'settings:changed': null;
  /** Tells a source window to remove a pane after it was moved to another window or torn out. */
  'pane:close': { paneId: string };
  /** Every `contrib/` feature's events (see `onContribEvent`). */
  [CONTRIB_EVENT]: ContribEvent;
}

export type EventChannel = keyof IpcEvents;
