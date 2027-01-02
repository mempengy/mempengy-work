import type { ProviderAuthState, ProviderUsage } from '../provider';
import type { Connected } from './common';
import type {
  GitAccountDraft,
  GitAccountInfo,
  GitAccountUpdate,
  GitHostingView,
  GitOAuthFlowStart,
  GitOAuthStartRequest,
  GitRemoteRepo,
  GitServerDraft,
  GitServerInfo,
  GitVerifyResult
} from '../git-hosting/types';
import type {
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
  /** The signed-in person's git servers and accounts (never their secrets), what may be added, and recent uses. */
  'gitHosting:view': () => GitHostingView;
  /** Adds a self-hosted server of a provider, where the administrator allows it. */
  'gitHosting:addServer': (draft: GitServerDraft) => GitServerInfo;
  /** Removes a server the person added, with their accounts on it. */
  'gitHosting:removeServer': (serverId: string) => boolean;
  /** Saves a token or password account. A token is checked with its host first. The secret is encrypted and never sent back. */
  'gitHosting:addAccount': (draft: GitAccountDraft) => GitAccountInfo;
  /** Renames an account, changes the paths it is for, or replaces its secret. */
  'gitHosting:updateAccount': (accountId: string, update: GitAccountUpdate) => GitAccountInfo;
  'gitHosting:removeAccount': (accountId: string) => boolean;
  /** Lets chats use the account without asking first, or asks again. */
  'gitHosting:setAutoApproved': (accountId: string, isAutoApproved: boolean) => boolean;
  /** Asks the host whether a saved account still works, and keeps what it says. */
  'gitHosting:verify': (accountId: string) => GitVerifyResult;
  /** Starts an OAuth sign-in to a server. Completion arrives via `gitHosting:authFlow`. */
  'gitHosting:startOAuth': (request: GitOAuthStartRequest) => GitOAuthFlowStart;
  'gitHosting:cancelOAuth': (flowId: string) => void;
  /** The repositories an account can reach, for picking one to clone. */
  'gitHosting:listRepos': (accountId: string, query?: string) => GitRemoteRepo[];
  /** Fetches usage / rate-limit windows for one or all connected providers that support it. */
  'providers:usage': (providerId?: string, force?: boolean) => Record<string, ProviderUsage>;
  /** Starts an OAuth device-code sign-in flow for a provider. Progress arrives via `providers:authState`. */
  'providers:startDeviceAuth': (providerId: ProviderId) => ProviderAuthState;
  /** Cancels an in-progress device-code sign-in flow for a provider. */
  'providers:cancelDeviceAuth': (providerId: ProviderId) => void;
  /** Opens the pending device-code verification URL in the user's browser (https only). */
  'providers:openAuthUrl': (providerId: ProviderId) => void;
}
