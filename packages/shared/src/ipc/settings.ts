import { theme } from '@mempengy/themes/active';
import type { PermissionMode, SandboxConfig } from '../events';
import type { ModelModalities, ProviderAuthStatus, ProviderMeta } from '../provider';

export type ProviderId = string;

/** A user-added OpenAI-compatible provider. Its id is "custom-<uid>" (no colon, so "provider:model" keeps splitting); models come from GET {baseUrl}/models. */
export interface CustomProvider {
  id: string;
  name: string;
  baseUrl: string;
}

export interface ModelEntry {
  provider: ProviderId; // built-in id or "custom-<uid>" for user-added providers
  id: string;
  /** Display name, when the provider reports one. */
  name?: string;
  /** Selectable variants (reasoning effort etc.), provider-defined; absent when the provider reports none. */
  variants?: string[];
  /** Supported input/output modalities when the provider reports them. */
  modalities?: ModelModalities;
  /** Whether the model takes pictures, when the provider says; absent means unknown. */
  vision?: boolean;
  /** Context window in tokens when reported by the provider. */
  contextWindow?: number;
  /** Who provides the model, as its provider's `source` says: `byok` is a key shared from the user's desktop. */
  source?: ProviderMeta['source'];
}

/** Canonical order for effort-style variants; variants outside it sort last, alphabetically. */
export const EFFORT_ORDER = ['minimal', 'none', 'low', 'medium', 'high', 'xhigh', 'max'];

export const effortRank = (effort: string) => {
  const i = EFFORT_ORDER.indexOf(effort);

  return i === -1 ? EFFORT_ORDER.length : i;
};

/** The kinds of helper work that can run on a model of their own: reading code and reviewing changes, reading the web, and quick jobs (titles, summaries). */
export const HELPER_ROLES = ['explore', 'research', 'quick'] as const;

export type HelperRole = (typeof HELPER_ROLES)[number];

export type HelperModels = Record<HelperRole, string>;

/** The roles Orchestrator gives a model to: the one that leads, the one that edits and the one that reads code. */
export const ORCHESTRATOR_ROLES = ['design', 'build', 'explore'] as const;

export type OrchestratorRole = (typeof ORCHESTRATOR_ROLES)[number];

/** A model for each role in Code chats; '' for Build or Explore means the Design model. The choices are kept while it is off. */
export type Orchestrator = { isOn: boolean } & Record<OrchestratorRole, string>;

export const ORCHESTRATOR_OFF: Orchestrator = { isOn: false, design: '', build: '', explore: '' };

/** The model a chat of this kind runs on, unless a feature chose one for it. */
export function chatModelOf({ activeModel, orchestrator }: { activeModel: string; orchestrator?: Orchestrator }, mode: string | undefined): string {
  return mode === 'code' && orchestrator?.isOn && orchestrator.design ? orchestrator.design : activeModel;
}

/** Token counts, summed. `input` excludes what was read from the cache, which is `cached`. */
export interface TokenTotals {
  input: number;
  cached: number;
  output: number;
  /** Model calls, and how many of them came back without token counts. */
  calls: number;
  unreported: number;
}

export type GitCredentialAuthMethod = 'oauth' | 'pat' | 'password';

/** A saved git credential, as the person sees it: never the secret. */
export interface GitCredentialInfo {
  id: string;
  label: string;
  kind: 'github' | 'gitlab' | 'password';
  authMethod: GitCredentialAuthMethod;
  host: string;
  /** Normalized HTTPS origin when self-hosted (e.g. `https://gitlab.corp.com`). Empty defaults to `https://<host>`. */
  baseUrl: string;
  /** The part of the host's paths it is for, such as `acme`. Empty for all of them. */
  pathPrefix: string;
  username: string;
  /** Verified account handle (e.g. `@mhilmy`), when known. */
  account: string;
  /** Space-separated granted scopes, when reported by the host. */
  scopes: string;
  /** OAuth client ID for self-hosted GitLab custom apps or Dynamic Client Registration. */
  clientId?: string;
  /** Chats may use it without asking first. */
  isAutoApproved: boolean;
  /** The host turned it down: it needs a new token. */
  needsSignIn: boolean;
  createdAt: number;
}

/** What a person enters to save a git credential. The secret goes to the server and is not shown again. */
export interface GitCredentialDraft {
  label: string;
  kind: GitCredentialInfo['kind'];
  host: string;
  baseUrl?: string;
  pathPrefix?: string;
  username?: string;
  secret: string;
  isAutoApproved?: boolean;
  /** When true, verify the token against the host before saving. */
  shouldVerify?: boolean;
}

/** In-place updates to an existing git credential (edit label/scope, rotate secret, or update client ID). */
export interface GitCredentialUpdate {
  label?: string;
  pathPrefix?: string;
  username?: string;
  secret?: string;
  clientId?: string;
  isAutoApproved?: boolean;
  shouldVerify?: boolean;
}

export interface GitOAuthStartRequest {
  kind: 'github' | 'gitlab';
  host?: string;
  baseUrl?: string;
  label?: string;
  pathPrefix?: string;
  clientId?: string;
  /** When set, reconnects and updates this credential in place instead of creating a new one. */
  credentialId?: string;
}

export interface GitOAuthFlowStart {
  flowId: string;
  kind: 'device' | 'pkce' | 'pat_required';
  userCode?: string;
  verificationUri?: string;
  expiresAt?: number;
  reason?: string;
}

export interface GitOAuthFlowEvent {
  flowId: string;
  kind: 'github' | 'gitlab';
  host: string;
  status: 'completed' | 'error';
  credential?: GitCredentialInfo;
  error?: string;
}

export interface GitCredentialVerifyResult {
  isValid: boolean;
  account?: string;
  scopes?: string;
  error?: string;
}

export interface GitRemoteRepo {
  id: string;
  fullName: string;
  name: string;
  cloneUrl: string;
  webUrl: string;
  isPrivate: boolean;
  defaultBranch?: string;
  language?: string;
}

/** What the git credentials of the signed-in person look like to them: the list, what the administrator allows, and what was used lately. */
export interface GitCredentialsView {
  credentials: GitCredentialInfo[];
  /** False when the server cannot keep a secret safely (no encryption key) or the administrator turned the feature off. */
  canAdd: boolean;
  /** Why not, in words. */
  reason: string;
  /** When not empty, the only hosts that may be added. */
  allowedHosts: string[];
  /** When non-empty, pushes are restricted to branches starting with this prefix. */
  pushBranchPrefix: string;
  /** Redirect URI for configuring manual self-hosted GitLab OAuth applications. */
  gitlabRedirectUri: string;
  /** Whether a chat has to be allowed before it may use a credential. */
  isApprovalRequired: boolean;
  uses: { credentialId: string; host: string; method: string; path: string; outcome: string; at: number }[];
}

/** Token usage over the last days, by the computer's local date. */
export interface UsageReport {
  /** Oldest first, one for every day in the range, including days with nothing. `day` is YYYY-MM-DD. */
  days: (TokenTotals & { day: string })[];
  /** Most tokens first. */
  models: (TokenTotals & { provider: string; model: string })[];
}

/** Everything the UI may know about settings. API keys are never included. */
export interface PublicSettings {
  /** Metadata for all built-in providers, supplied by their ModelProvider implementations. */
  providers: ProviderMeta[];
  /** Built-ins always present; custom providers as added. True when an API key or OAuth credential is stored. */
  keys: Record<string, boolean>;
  /** Secret-free connection metadata per provider (method used, optional account label, reauth flag). */
  authStatus: Record<string, ProviderAuthStatus>;
  ollamaUrl: string;
  customProviders: CustomProvider[];
  models: ModelEntry[];
  activeModel: string; // "provider:model"
  /** The model for each kind of helper work ("provider:model"); empty means the chat's own model. */
  helperModels: HelperModels;
  orchestrator: Orchestrator;
  workspace: string | null;
  recents: string[];
  contextLimits: Record<string, number>;
  /** The chosen variant (reasoning effort etc.) per "provider:model"; "" or absent = provider default. */
  activeVariants: Record<string, string>;
  permissionMode: PermissionMode;
  sandbox: SandboxConfig;
  sandboxAvailable: boolean;
  sandboxLabel: string | null;
  /** Agents that may run at the same time; more wait their turn. */
  maxParallelAgents: number;
  /** Standing instructions that apply to every chat. */
  instructions: string;
  /** Who the agent is called, how it talks, and what to call the user. */
  profile: Profile;
  /** False until the first-launch dialog has been finished or dismissed. */
  onboarded: boolean;
  encryptionAvailable: boolean;
}

/** Instructions everyone on the project gets (its file), or the user's own for it (kept in the app). */
export type InstructionScope = 'shared' | 'personal';

export interface ProjectInstructions {
  path: string;
  exists: boolean;
  content: string;
}

export interface Profile {
  personaName: string;
  tone: string;
  userName: string;
}

export const DEFAULT_PERSONA = theme.brand.persona;

export const PROFILE_LIMITS = { name: 40, tone: 500 } as const;

/** The renderer may change the active model and modes; model lists come from the providers and are never edited here. */
export type SettingsPatch = Partial<Pick<PublicSettings, 'activeModel' | 'permissionMode' | 'sandbox' | 'maxParallelAgents'>> & {
  helperModels?: Partial<HelperModels>;
  orchestrator?: Partial<Orchestrator>;
};
