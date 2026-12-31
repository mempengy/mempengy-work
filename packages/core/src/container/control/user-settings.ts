// The user's settings and connectors as the control plane reads and updates them directly from Postgres rows,
// never with virtual-file emulation or Proxy double-execution.
import { isRecord } from '@mempengy/shared/guards';
import type { ProviderMeta } from '@mempengy/shared/ipc';
import { createBuiltinProviders } from '../../agent/providers/registry';
import type { ModelProvider } from '../../agent/providers/types';
import { CHATGPT_RESOURCE } from '../../agent/providers/auth/chatgpt';
import { LENT_PROVIDER_ORIGINS } from '../../agent/providers/lent';
import { Settings, type Cipher, type SettingsStorage } from '../../settings';
import { completeStored, type Stored } from '../../settings/stored';
import type { ContainerConnector, ContainerProvider } from '../protocol';
import { applyRowChanges, diffObjectRows, readObjectRows, type RowChanges, type Rows, type UserDocuments } from './documents';
import type { ManagedProvider } from './managed-secrets';

/**
 * A provider's models are dropped from settings that do not know the provider, so whoever saves names every one this server has:
 * the built-in ones are always known, `contributed` are those of features and the operator.
 */
export function providerMetas(contributed: readonly ModelProvider[]): () => ProviderMeta[] {
  return () => [...createBuiltinProviders(), ...contributed].map((provider) => provider.meta);
}

/** Direct row-backed storage for `Settings` over a user's `user_documents` row map. */
export function rowsSettingsStorage(rows: Rows, onWrite?: (changes: RowChanges) => void): SettingsStorage {
  const commit = (document: string, next: Record<string, unknown>) => {
    if (!onWrite) {
      throw new Error('These documents were opened to be read.');
    }

    const changes = diffObjectRows(rows, document, next);
    applyRowChanges(rows, changes);
    if (changes.size) {
      onWrite(changes);
    }
  };

  return {
    readSettings: () => readObjectRows(rows, 'settings.json') as Partial<Stored>,
    writeSettings: (stored) => commit('settings.json', stored as unknown as Record<string, unknown>),
    secrets: {
      read: () => readObjectRows(rows, 'secrets.json') as Partial<Record<string, string>>,
      write: (encrypted) => commit('secrets.json', encrypted as Record<string, unknown>)
    }
  };
}

export const openSettingsFromRows = (
  rows: Rows,
  cipher: Cipher,
  contributed: readonly ModelProvider[] = [],
  onWrite?: (changes: RowChanges) => void
): Settings => new Settings(rowsSettingsStorage(rows, onWrite), cipher, undefined, providerMetas(contributed));

export interface MutateSettingsTarget {
  documents: UserDocuments;
  ownerId: string;
  cipher: Cipher;
  contributed?: readonly ModelProvider[];
  localRows?: Rows;
}

/** Runs one `Settings` mutation directly under the user's Postgres document lock, without double execution. */
export function mutateUserSettings<Result>(
  { documents, ownerId, cipher, contributed = [], localRows }: MutateSettingsTarget,
  work: (settings: Settings) => Result | Promise<Result>
): Promise<Result> {
  return documents.updateRows(ownerId, (lockedRows, record) => {
    const settings = openSettingsFromRows(lockedRows, cipher, contributed, (changes) => {
      record(changes);
      if (localRows) {
        applyRowChanges(localRows, changes);
      }
    });

    return work(settings);
  });
}

/** The origin of an address a person gave, or nothing when it is not a web address. */
export function originOf(address: string): string | undefined {
  try {
    const url = new URL(address);

    return url.protocol === 'https:' || url.protocol === 'http:' ? url.origin : undefined;
  } catch {
    return undefined;
  }
}

/** The hosts of the built-in providers: those a key can be lent for, and the sign-in with a plan, which cannot be lent. */
const PROVIDER_ORIGINS: Readonly<Record<string, string>> = { ...LENT_PROVIDER_ORIGINS, 'openai-chatgpt': new URL(CHATGPT_RESOURCE).origin };

/** Where the requests of each provider may go: its own hosts, or the address the person entered. */
export function providerOrigins(settings: Settings, id: string): string[] {
  const custom = settings.customProvider(id);
  const builtIn = id === 'ollama' ? settings.ollamaUrl : PROVIDER_ORIGINS[id];
  const address = custom ? custom.baseUrl : builtIn;
  const origin = address ? originOf(address) : undefined;

  return origin ? [origin] : [];
}

/** `contributed` are the providers that features add, which say themselves where their requests go. */
export function containerProviders(
  settings: Settings,
  contributed: readonly ModelProvider[] = [],
  managed: readonly ManagedProvider[] = []
): ContainerProvider[] {
  const theirs = new Map(contributed.map((provider) => [provider.meta.id, [...(provider.origins ?? [])]]));
  const ids = [...new Set([...Object.keys(PROVIDER_ORIGINS), 'ollama', ...theirs.keys(), ...settings.customProviders.map((provider) => provider.id)])];
  // A provider that takes no key counts as connected once models of it were picked.
  const isConnected = (id: string) => !!settings.getCredential(id) || (id === 'ollama' && settings.connectedProviders().includes(id));

  const configured = managed.map(({ meta, baseUrl, upstreamModels, isAutoPopulated }) => ({
    id: meta.id,
    isConnected: false,
    origins: [new URL(baseUrl).origin],
    managed: {
      label: meta.label,
      baseUrl,
      models: upstreamModels.map(({ id, model }) => ({ id, model })),
      ...(isAutoPopulated ? { isAutoPopulated: true } : {})
    }
  }));

  return [...ids.map((id) => ({ id, isConnected: isConnected(id), origins: theirs.get(id) ?? providerOrigins(settings, id) })), ...configured];
}

/** The settings as saved. Nothing in that document is a secret: keys and sign-ins are in another. */
export function containerSettings(rows: Rows): Record<string, unknown> {
  return { ...completeStored(readObjectRows(rows, 'settings.json') as Partial<Stored>) };
}

const strings = (value: unknown): Record<string, string> =>
  isRecord(value) ? Object.fromEntries(Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === 'string')) : {};

/** An address without a user name or password in it. */
function withoutSignIn(address: string): string {
  try {
    const url = new URL(address);
    url.username = '';
    url.password = '';

    return url.toString();
  } catch {
    return '';
  }
}

/**
 * The connectors the user set up, as their container knows them: an address without its headers or client secret, or a command with
 * the values it was given, which it cannot work without.
 */
export function containerConnectors(rows: Rows): ContainerConnector[] {
  const servers = readObjectRows(rows, 'mcp.json');

  return Object.entries(servers).flatMap(([name, server]): ContainerConnector[] => {
    if (!isRecord(server)) {
      return [];
    }

    const isEnabled = server.enabled !== false && server.disabled !== true;
    if (typeof server.url === 'string') {
      return [{ id: name, name, isEnabled, kind: 'http', url: withoutSignIn(server.url) }];
    }

    if (typeof server.command === 'string') {
      const args = Array.isArray(server.args) ? server.args.filter((arg): arg is string => typeof arg === 'string') : [];

      return [{ id: name, name, isEnabled, kind: 'command', command: server.command, args, env: strings(server.env) }];
    }

    return [];
  });
}
