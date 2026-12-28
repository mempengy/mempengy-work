import type { ProviderAuthState, ProviderUsage } from '../provider';
import type { Connected } from './common';
import type { ComputerFolders } from './projects';
import type {
  ComputeJoin,
  ComputeRuntimeInfo,
  GitCredentialDraft,
  GitCredentialInfo,
  GitCredentialsView,
  InstructionScope,
  Profile,
  ProjectInstructions,
  ProviderId,
  PublicSettings,
  SettingsPatch,
  UsageReport
} from './settings';

export type InstructionsTarget = { kind: 'thread'; threadId: string } | { kind: 'project'; projectId: string };

/** Settings, model providers, instructions, usage and computer use. */
export interface SettingsIpc {
  'settings:get': () => PublicSettings;
  /** Throws only when the key was not saved. */
  'settings:setKey': (provider: ProviderId, key: string) => Connected;
  /** Signs out first where the provider has a sign-out; `warning` says when it could not be confirmed. */
  'settings:clearKey': (provider: ProviderId) => Connected;
  'settings:connectOllama': (url: string) => PublicSettings;
  'settings:update': (patch: SettingsPatch) => PublicSettings;
  'profile:set': (patch: Partial<Profile>) => PublicSettings;
  'settings:finishOnboarding': () => PublicSettings;
  'settings:restartOnboarding': () => PublicSettings;
  'instructions:setGlobal': (text: string) => PublicSettings;
  /** Resolve the folder on the owning host, independently of other windows' selections. */
  'instructions:project': (target: InstructionsTarget) => ProjectInstructions | null;
  'instructions:saveProject': (content: string, target: InstructionsTarget) => ProjectInstructions | null;
  /** A suggestion written by the model from the chat's folder; nothing is saved. */
  'instructions:draft': (threadId: string, scope: InstructionScope) => string;
  'settings:setContextLimit': (model: string, tokens: number) => PublicSettings;
  'settings:setVariant': (model: string, variant: string) => PublicSettings;
  /** Selects the chat model, with its variant. */
  'settings:selectModelVariant': (model: string, variant: string) => PublicSettings;
  /** Adds a user provider (name + OpenAI-compatible base URL + key). Its model list comes from the provider. */
  'providers:addCustom': (name: string, baseUrl: string, key: string) => Connected;
  /** Removes a user provider, its key and its models. */
  'providers:removeCustom': (id: string) => PublicSettings;
  /** Tokens this app's model calls used on each of the last `days` days. */
  'usage:daily': (days: number) => UsageReport;
  /** One chat's tokens by model, its helpers' included. */
  'usage:chat': (threadId: string) => UsageReport['models'];
  /** The compute runtimes the signed-in user has joined to this server. */
  'compute:list': () => ComputeRuntimeInfo[];
  /** Joins a new runtime: returns its credential once. `workspaceId` limits it to one workspace. */
  'compute:join': (label: string, workspaceId?: string) => ComputeJoin;
  /** The folders inside one folder of the person's computer (its project folder without a path), or null when this server's files are its own. Starts a computer if it can and none is connected. */
  'compute:folders': (path?: string, workspaceId?: string) => ComputerFolders | null;
  /** Clones a repository onto the person's computer, in a folder of its own, and says where. Link that folder to a project afterwards. */
  'compute:clone': (address: string, workspaceId?: string) => { folder: string };
  /** Removes a runtime of the user: its credential stops working and its connection is closed. */
  'compute:remove': (runtimeId: string) => boolean;
  /** The signed-in person's saved git credentials (never their secrets), what may be added, and recent uses. */
  'gitCredentials:list': () => GitCredentialsView;
  /** Saves a credential for the signed-in person. The secret is encrypted on the server and never sent back. */
  'gitCredentials:add': (draft: GitCredentialDraft) => GitCredentialInfo;
  'gitCredentials:remove': (credentialId: string) => boolean;
  /** Lets chats use the credential without asking first, or asks again. */
  'gitCredentials:setAutoApproved': (credentialId: string, isAutoApproved: boolean) => boolean;
  /** Fetches usage / rate-limit windows for one or all connected providers that support it. */
  'providers:usage': (providerId?: string, force?: boolean) => Record<string, ProviderUsage>;
  /** Starts an OAuth device-code sign-in flow for a provider. Progress arrives via `providers:authState`. */
  'providers:startDeviceAuth': (providerId: ProviderId) => ProviderAuthState;
  /** Cancels an in-progress device-code sign-in flow for a provider. */
  'providers:cancelDeviceAuth': (providerId: ProviderId) => void;
  /** Opens the pending device-code verification URL in the user's browser (https only). */
  'providers:openAuthUrl': (providerId: ProviderId) => void;
}
