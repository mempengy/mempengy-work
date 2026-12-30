import { isDeepStrictEqual } from 'node:util';
import { isRecord } from '@mempengy/shared/guards';
import { copy } from '@mempengy/themes/active';
import { DISK_FILES, readJson, type TextFiles } from '../json-file';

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
      /** The client id the provider issued to this app, needed to refresh. */
      clientId?: string;
      needsReauth?: boolean;
    };

/** What a provider issued to this install the first time someone signed in. Not a token, but kept as private as one. */
export interface OAuthRegistration {
  /** Opaque id of this install. Created before the first sign-in. */
  hostId: string;
  clientId?: string;
  /** The identity token of the last sign-in, sent back as a hint so the account picker is skipped. */
  idToken?: string;
  subject?: string;
  email?: string;
}

const CREDENTIAL_PREFIX = '__cred__:';

function serializeCredential(cred: ProviderCredential): string {
  if (cred.kind === 'apiKey') {
    return cred.apiKey;
  }

  return `${CREDENTIAL_PREFIX}${JSON.stringify(cred)}`;
}

function parseCredential(raw: string): ProviderCredential | undefined {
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

/** Under what name the sign-in registration of a provider is kept: its client id, host id and last identity token. It outlives a sign-out. */
export const registrationSecret = (provider: string) => `registration:${provider}`;

/** Under what name a feature's key is kept, beside those of the model providers. */
export const featureSecret = (feature: string, name: string) => `contrib:${feature}:${name}`;

/** A feature's keys: stored encrypted, never sent to a window. */
export interface FeatureSecrets {
  get(name: string): string | undefined;
  has(name: string): boolean;
  /** Throws when the key is empty or the machine cannot encrypt. */
  set(name: string, value: string): void;
  remove(name: string): void;
}

/** Direct object-level backing for `SecretStore`, avoiding virtual-file serialization when stored in database rows. */
export interface SecretStorage {
  read(): Partial<Record<string, string>> | undefined;
  write(encrypted: Partial<Record<string, string>>): void;
}

/** The keys and sign-ins, encrypted in a file of their own. They stay in the main process: the window is only told which ones exist. */
export class SecretStore {
  /** By provider, or by `featureSecret`: encrypted base64. */
  private encrypted: Partial<Record<string, string>>;
  private readonly storage: SecretStorage;

  constructor(
    location: string | SecretStorage,
    private cipher: Cipher,
    files: TextFiles = DISK_FILES
  ) {
    this.storage =
      typeof location === 'string'
        ? {
            read: () => {
              const parsed = readJson<unknown>(location, undefined, files.read);

              return isRecord(parsed) ? (parsed as Partial<Record<string, string>>) : undefined;
            },
            write: (encrypted) => files.write(location, JSON.stringify(encrypted), 0o600)
          }
        : location;
    this.encrypted = { ...(this.storage.read() ?? {}) };
  }

  /**
   * Reads the file again. A file that is missing or cannot be read whole leaves what is held. True when something differs. Every write
   * of this store's own is on disk before it returns, so there is none to lose.
   */
  reload(): boolean {
    const encrypted = this.storage.read();
    if (!encrypted || isDeepStrictEqual(encrypted, this.encrypted)) {
      return false;
    }

    this.encrypted = { ...encrypted };

    return true;
  }

  get isAvailable(): boolean {
    return this.cipher.available();
  }

  has(id: string): boolean {
    return !!this.encrypted[id];
  }

  private read(id: string): string | undefined {
    const saved = this.encrypted[id];
    if (!saved) {
      return undefined;
    }

    try {
      return this.cipher.decrypt(saved);
    } catch {
      return undefined;
    }
  }

  private write(id: string, plainText: string) {
    this.encrypted[id] = this.cipher.encrypt(plainText);
    this.save();
  }

  /** Called after each write to the file, so another server sharing it can be told. */
  onSaved?: () => void;

  private save() {
    this.storage.write(this.encrypted);
    this.onSaved?.();
  }

  /** A key exactly as it was stored. */
  key(id: string): string | undefined {
    return this.read(id);
  }

  setKey(id: string, key: string) {
    if (!this.isAvailable) {
      throw new Error(copy.system.settings.noSecureKey);
    }

    const trimmedKey = key.trim();
    if (!trimmedKey) {
      throw new Error(copy.system.settings.emptyKey);
    }

    this.write(id, trimmedKey);
  }

  /** An API key or an OAuth token bundle. */
  credential(provider: string): ProviderCredential | undefined {
    return parseCredential(this.read(provider) ?? '');
  }

  setCredential(provider: string, credential: ProviderCredential) {
    if (!this.isAvailable) {
      throw new Error(copy.system.settings.noSecureCredentials);
    }

    if (credential.kind === 'apiKey' && !credential.apiKey.trim()) {
      throw new Error(copy.system.settings.emptyKey);
    }

    if (credential.kind === 'oauth' && !credential.accessToken) {
      throw new Error(copy.system.settings.emptyToken);
    }

    this.write(provider, serializeCredential(credential.kind === 'apiKey' ? { kind: 'apiKey', apiKey: credential.apiKey.trim() } : credential));
  }

  remove(id: string) {
    delete this.encrypted[id];
    this.save();
  }
}
