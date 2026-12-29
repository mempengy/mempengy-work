// The user's settings and connectors as the control plane reads them: from their documents, never with a secret for a container.
import { isRecord } from '@mempengy/shared/guards';
import { LENT_PROVIDER_ORIGINS } from '../../agent/providers/lent';
import { readJson, type TextFiles } from '../../json-file';
import { Settings, type Cipher } from '../../settings';
import { readStored } from '../../settings/stored';
import type { ContainerConnector, ContainerProvider } from '../protocol';
import { DOCUMENTS_DIR } from './documents';

export const openSettings = (files: TextFiles, cipher: Cipher): Settings => new Settings(DOCUMENTS_DIR, cipher, undefined, undefined, files);

/** The origin of an address a person gave, or nothing when it is not a web address. */
export function originOf(address: string): string | undefined {
  try {
    const url = new URL(address);

    return url.protocol === 'https:' || url.protocol === 'http:' ? url.origin : undefined;
  } catch {
    return undefined;
  }
}

/** Where the requests of each provider may go: its own hosts, or the address the person entered. */
export function providerOrigins(settings: Settings, id: string): string[] {
  const custom = settings.customProvider(id);
  const builtIn = id === 'ollama' ? settings.ollamaUrl : LENT_PROVIDER_ORIGINS[id];
  const address = custom ? custom.baseUrl : builtIn;
  const origin = address ? originOf(address) : undefined;

  return origin ? [origin] : [];
}

export function containerProviders(settings: Settings): ContainerProvider[] {
  const ids = [...new Set([...Object.keys(LENT_PROVIDER_ORIGINS), 'ollama', ...settings.customProviders.map((provider) => provider.id)])];
  // A provider that takes no key counts as connected once models of it were picked.
  const isConnected = (id: string) => !!settings.getCredential(id) || (id === 'ollama' && settings.connectedProviders().includes(id));

  return ids.map((id) => ({ id, isConnected: isConnected(id), origins: providerOrigins(settings, id) }));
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
