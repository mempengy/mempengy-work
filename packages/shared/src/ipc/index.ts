/**
 * The channels between the window and the main process. Each area declares its own in `<area>-channels.ts` (the huddle in
 * `../huddle/ipc.ts`); this file joins them. The types they carry are in the files beside this one, and can be imported from here.
 */
import type { AppIpc } from './app-channels';
import type { ArtifactIpc } from './artifact-channels';
import type { CaptureIpc } from './capture-channels';
import type { ChatIpc } from './chat-channels';
import type { ExtensionIpc } from './extension-channels';
import type { ProjectIpc } from './project-channels';
import type { SettingsIpc } from './settings-channels';

export type {
  Modality,
  ModelModalities,
  ProviderAuth,
  ProviderAuthMethod,
  ProviderAuthState,
  ProviderAuthStatus,
  ProviderMeta,
  ProviderUsage,
  UsagePeriod,
  UsageUnit,
  UsageWindow
} from '../provider';
export type { TunnelInfo } from './app-channels';
export * from './common';
export * from './settings';
export type { InstructionsTarget } from './settings-channels';
export * from './chats';
export * from './projects';
export * from './artifacts';
export * from './connectors';
export * from './plugins';
export * from './data';
export * from './events';

/** The single source of truth for request/response IPC. Main implements it; preload and renderer call it. A channel is declared in the interface of its area, and a duplicate name in two areas fails to compile. */
export interface IpcInvoke extends AppIpc, ArtifactIpc, CaptureIpc, ChatIpc, ExtensionIpc, ProjectIpc, SettingsIpc {}

export type Channel = keyof IpcInvoke;
