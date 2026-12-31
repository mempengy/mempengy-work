import { desktopChannels, modelChannels, scopedChannels, scopedResults } from './features/registry';
import { decodePlaceId } from './place-id';
import { coreRouting, type ChannelRouting, type IdPath } from './ipc/routing';

/** How a channel reaches a host: a core channel's entry in `coreRouting`, a feature channel's from its contract. */
export function routingOf(channel: string): ChannelRouting | undefined {
  if (Object.hasOwn(coreRouting, channel)) {
    return coreRouting[channel as keyof typeof coreRouting];
  }

  if (channel.startsWith('contrib:')) {
    return {
      destination: desktopChannels.has(channel) ? 'localOnly' : 'byId',
      ids: scopedChannels.get(channel),
      result: scopedResults.get(channel),
      ...(modelChannels.has(channel) ? { usesModel: true as const } : {})
    };
  }

  return undefined;
}

function pathsOf(channel: string, args: readonly unknown[]): IdPath[] {
  const routing = routingOf(channel);

  return [...(routing?.ids ?? []).map((index): IdPath => [index]), ...(routing?.nestedIds?.(args) ?? [])];
}

function valueAt(value: unknown, path: IdPath): unknown {
  return path.reduce<unknown>((inner, key) => (inner && typeof inner === 'object' ? (inner as Record<string | number, unknown>)[key] : undefined), value);
}

function replaceAt(value: unknown, path: IdPath, transform: (id: unknown) => unknown): unknown {
  if (!path.length) {
    return transform(value);
  }

  const [key, ...rest] = path;
  if (!value || typeof value !== 'object') {
    return value;
  }

  const copy = (Array.isArray(value) ? [...value] : { ...value }) as Record<string | number, unknown>;
  copy[key] = replaceAt(copy[key], rest, transform);

  return copy;
}

/** The arguments with every identifier the channel declares passed through `transform`; other values, such as text, are left alone. */
export function mapIdArguments(channel: string, args: readonly unknown[], transform: (id: unknown) => unknown): unknown[] {
  return pathsOf(channel, args).reduce<unknown[]>((current, path) => replaceAt(current, path, transform) as unknown[], [...args]);
}

/** Select a destination without inspecting text or silently mixing local and remote IDs. */
export function placeForCall(channel: string, args: readonly unknown[], fallback?: string | null): string | null | undefined {
  const ids = pathsOf(channel, args)
    .map((path) => valueAt(args, path))
    .filter((value): value is string => typeof value === 'string' && value.length > 0);
  const places = new Set(ids.map((id) => decodePlaceId(id)?.placeId ?? null));
  if (places.size > 1) {
    throw new Error('Cannot mix places in one operation');
  }

  return places.size ? (places.values().next().value ?? null) : fallback;
}
