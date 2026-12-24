import type { ComputerSessionState } from '../computer';
import type { ProviderAuthState, ProviderUsage } from '../provider';
import type { Connected } from './common';
import type {
  ComputerPermission,
  ComputerStatus,
  InstructionScope,
  MemoryNote,
  Profile,
  ProjectInstructions,
  ProviderId,
  PublicSettings,
  SearchProviderId,
  SettingsPatch,
  UsageReport
} from './settings';

/** Settings, model providers, instructions, memory, usage and computer use. */
export interface SettingsIpc {
  'settings:get': () => PublicSettings;
  /** Throws only when the key was not saved. */
  'settings:setKey': (provider: ProviderId, key: string) => Connected;
  'settings:clearKey': (provider: ProviderId) => PublicSettings;
  'settings:setSearchKey': (provider: SearchProviderId, key: string) => PublicSettings;
  'settings:clearSearchKey': (provider: SearchProviderId) => PublicSettings;
  'settings:setSearch': (patch: { provider?: SearchProviderId; searxngUrl?: string }) => PublicSettings;
  'settings:connectOllama': (url: string) => PublicSettings;
  'settings:update': (patch: SettingsPatch) => PublicSettings;
  'computer:status': () => ComputerStatus;
  /** Who holds the computer now; changes arrive as the `computer:session` event. */
  'computer:session': () => ComputerSessionState | null;
  'computer:showApp': () => void;
  'computer:openPermission': (which: ComputerPermission) => ComputerStatus;
  'memory:list': () => MemoryNote[];
  'memory:remove': (id: number) => MemoryNote[];
  'memory:clear': () => MemoryNote[];
  'profile:set': (patch: Partial<Profile>) => PublicSettings;
  'settings:finishOnboarding': () => PublicSettings;
  'settings:restartOnboarding': () => PublicSettings;
  'instructions:setGlobal': (text: string) => PublicSettings;
  /** The instructions file of a chat's folder, or of the open folder when no chat is given. */
  'instructions:project': (threadId?: string) => ProjectInstructions | null;
  'instructions:saveProject': (content: string, threadId?: string) => ProjectInstructions | null;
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
  /** Fetches usage / rate-limit windows for one or all connected providers that support it. */
  'providers:usage': (providerId?: string, force?: boolean) => Record<string, ProviderUsage>;
  /** Starts an OAuth device-code sign-in flow for a provider. Progress arrives via `providers:authState`. */
  'providers:startDeviceAuth': (providerId: ProviderId) => ProviderAuthState;
  /** Cancels an in-progress device-code sign-in flow for a provider. */
  'providers:cancelDeviceAuth': (providerId: ProviderId) => void;
  /** Opens the pending device-code verification URL in the user's browser (https only). */
  'providers:openAuthUrl': (providerId: ProviderId) => void;
}
