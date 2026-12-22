import type { ComputerMode } from '../shared/computer';
import {
  type CustomProvider,
  type HelperModels,
  type ModelEntry,
  type Profile,
  type ProviderMeta,
  type SearchProviderId,
  DEFAULT_PERSONA
} from '../shared/ipc';
import type { PermissionMode, SandboxConfig } from '../shared/events';
import { DEFAULT_BUDGET_TOKENS, DEFAULT_HATCH_LIMIT, DEFAULT_PARALLEL_AGENTS } from '../shared/huddle/hats';

/** What the settings files hold, and the values they start from. */

/** Encrypts secrets at rest. Electron's safeStorage (macOS Keychain) in the app; swappable in tests. */
export interface Cipher {
  available(): boolean;
  encrypt(plain: string): string; // base64
  decrypt(b64: string): string;
}

/** Stored credential for a model provider. Legacy plain-string entries in secrets.json deserialize as `apiKey`. */
export type ProviderCredential =
  | { kind: 'apiKey'; apiKey: string }
  | {
      kind: 'oauth';
      accessToken: string;
      refreshToken?: string;
      expiresAt?: number;
      scope?: string;
      account?: string;
      needsReauth?: boolean;
    };

export const CREDENTIAL_PREFIX = '__cred__:';

export function serializeCredential(cred: ProviderCredential): string {
  if (cred.kind === 'apiKey') {
    return cred.apiKey;
  }

  return `${CREDENTIAL_PREFIX}${JSON.stringify(cred)}`;
}

export function parseCredential(raw: string): ProviderCredential | undefined {
  if (!raw) {
    return undefined;
  }

  if (raw.startsWith(CREDENTIAL_PREFIX)) {
    try {
      const parsed = JSON.parse(raw.slice(CREDENTIAL_PREFIX.length)) as Partial<ProviderCredential>;
      if (parsed.kind === 'oauth' && typeof parsed.accessToken === 'string' && parsed.accessToken) {
        return parsed as ProviderCredential;
      }

      if (parsed.kind === 'apiKey' && typeof parsed.apiKey === 'string' && parsed.apiKey) {
        return parsed as ProviderCredential;
      }
    } catch {
      return undefined;
    }

    return undefined;
  }

  return { kind: 'apiKey', apiKey: raw };
}

export const isUrlOnly = (meta: ProviderMeta) => meta.auth.length === 1 && meta.auth[0].kind === 'url';
export const hasUrlAuth = (meta: ProviderMeta) => meta.auth.some((auth) => auth.kind === 'url');

export interface Stored {
  ollamaUrl: string;
  /** User-added OpenAI-compatible providers. */
  customProviders: CustomProvider[];
  models: ModelEntry[];
  activeModel: string;
  /** "provider:model" for each kind of helper work; empty means the chat's own model. */
  helperModels: HelperModels;
  workspace: string | null;
  recents: string[];
  /** Context window overrides by "provider:model", in tokens. */
  contextLimits: Record<string, number>;
  /** The chosen variant (reasoning effort etc.) per "provider:model". */
  activeVariants: Record<string, string>;
  permissionMode: PermissionMode;
  sandbox: SandboxConfig;
  /** Unset until the user chooses; see `Settings.computerAccess`. */
  computerAccess?: ComputerMode;
  /** The on/off switch this setting was before. Read, never written. */
  computerUse?: boolean;
  searchProvider: SearchProviderId;
  searxngUrl: string;
  instructions: string;
  profile: Profile;
  onboarded: boolean;
  /** Skill ids ("user:name" / "project:name") the user switched off. */
  disabledSkills: string[];
  /** Tokens a new huddle may spend before it pauses and asks. */
  huddleBudget: number;
  maxParallelAgents: number;
  /** Experimental: whether huddles are available at all. */
  huddleEnabled: boolean;
  /** Whether the facilitator may hatch experts of its own, kept in the chat. */
  huddleHatch: boolean;
  huddleHatchLimit: number;
}

export const DEFAULTS: Stored = {
  ollamaUrl: 'http://127.0.0.1:11434',
  customProviders: [],
  models: [], // nothing is available until a provider is connected
  activeModel: '',
  helperModels: { explore: '', research: '', quick: '' },
  workspace: null,
  recents: [],
  contextLimits: {},
  activeVariants: {},
  permissionMode: 'ask',
  sandbox: { enabled: true, network: false, registries: true },
  searchProvider: 'duckduckgo',
  searxngUrl: '',
  instructions: '',
  profile: { personaName: DEFAULT_PERSONA, tone: '', userName: '' },
  disabledSkills: [],
  huddleBudget: DEFAULT_BUDGET_TOKENS,
  maxParallelAgents: DEFAULT_PARALLEL_AGENTS,
  huddleEnabled: false,
  huddleHatch: true,
  huddleHatchLimit: DEFAULT_HATCH_LIMIT,
  onboarded: false
};
