// The user's settings and connectors as the control plane reads them: from their documents, never with a secret for a container.
import { isRecord } from '@mempengy/shared/guards';
import type { CustomProvider, ProviderMeta } from '@mempengy/shared/ipc';
import { createBuiltinProviders } from '../../agent/providers/registry';
import type { ModelProvider } from '../../agent/providers/types';
import { CHATGPT_RESOURCE } from '../../agent/providers/auth/chatgpt';
import { LENT_PROVIDER_ORIGINS } from '../../agent/providers/lent';
import { readJson, type TextFiles } from '../../json-file';
import { Settings, type Cipher } from '../../settings';
import type { FeatureSecrets } from '../../settings/secrets';
import { readStored } from '../../settings/stored';
import type { ContainerConnector, ContainerProvider } from '../protocol';
import { DOCUMENTS_DIR, type UserDocuments } from './documents';
import type { ManagedProvider } from './managed-secrets';

/**
 * A provider's models are dropped from settings that do not know the provider, so whoever saves names every one this server has:
 * the built-in ones are always known, `contributed` are those of features and the operator.
 */
export function providerMetas(contributed: readonly ModelProvider[]): () => ProviderMeta[] {
  return () => [...createBuiltinProviders(), ...contributed].map((provider) => provider.meta);
}

export const openSettings = (files: TextFiles, cipher: Cipher, contributed: readonly ModelProvider[] = []): Settings =>
  new Settings({ dir: DOCUMENTS_DIR, files }, cipher, undefined, providerMetas(contributed));

const MUTATOR_PREFIX = /^(set|add|remove|clear|update|finish|restart|select)/;

/**
 * Opens a `Settings` view over per-call scratch `files` whose mutating methods automatically replay inside the user's Postgres
 * document lock (`documents.update`), queued via `queueWrite`.
 */
export function openLockedSettings({
  documents,
  ownerId,
  scratch,
  queueWrite,
  cipher,
  contributed
}: {
  documents: UserDocuments;
  ownerId: string;
  scratch: TextFiles;
  queueWrite: (save: () => Promise<unknown>) => void;
  cipher: Cipher;
  contributed: readonly ModelProvider[];
}): Settings {
  const target = openSettings(scratch, cipher, contributed);
  let depth = 0;
  const runChange = <Result>(here: () => Result, again: (settings: Settings) => unknown): Result => {
    depth++;
    let result: Result;
    try {
      result = here();
    } finally {
      depth--;
    }

    if (!depth) {
      queueWrite(() => documents.update(ownerId, (files) => void again(openSettings(files, cipher, contributed))));
    }

    return result;
  };

  return new Proxy(target, {
    get(instance, property, receiver) {
      if (property === 'featureSecrets') {
        return (feature: string): FeatureSecrets => {
          const here = instance.featureSecrets(feature);

          return {
            get: (name) => here.get(name),
            has: (name) => here.has(name),
            set: (name, value) =>
              runChange(
                () => here.set(name, value),
                (settings) => settings.featureSecrets(feature).set(name, value)
              ),
            remove: (name) =>
              runChange(
                () => here.remove(name),
                (settings) => settings.featureSecrets(feature).remove(name)
              )
          };
        };
      }

      const value = Reflect.get(instance, property, receiver);
      if (typeof property !== 'string' || typeof value !== 'function' || !MUTATOR_PREFIX.test(property)) {
        return typeof value === 'function' ? value.bind(receiver) : value;
      }

      return (...args: unknown[]) => {
        if (property === 'addCustomProvider') {
          let made: CustomProvider | undefined;

          return runChange(
            () => (made = value.apply(instance, args) as CustomProvider),
            (settings) => settings.putCustomProvider(made!, args[2] as string)
          );
        }

        return runChange(
          () => value.apply(instance, args),
          (settings) => (settings as unknown as Record<string, (...params: unknown[]) => unknown>)[property](...args)
        );
      };
    }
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

  const configured = managed.map(({ meta, baseUrl, upstreamModels }) => ({
    id: meta.id,
    isConnected: false,
    origins: [new URL(baseUrl).origin],
    managed: { label: meta.label, baseUrl, models: upstreamModels.map(({ id, model }) => ({ id, model })) }
  }));

  return [...ids.map((id) => ({ id, isConnected: isConnected(id), origins: theirs.get(id) ?? providerOrigins(settings, id) })), ...configured];
}

/** The settings as saved. Nothing in that document is a secret: keys and sign-ins are in another. */
export function containerSettings(files: TextFiles): Record<string, unknown> {
  return { ...readStored(`${DOCUMENTS_DIR}/settings.json`, files.read) };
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
export function containerConnectors(files: TextFiles): ContainerConnector[] {
  const document = readJson<{ mcpServers?: unknown }>(`${DOCUMENTS_DIR}/mcp.json`, {}, files.read);
  const servers = isRecord(document.mcpServers) ? document.mcpServers : {};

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
