import type { EventChannel, IpcEvents } from '@mempengy/shared/ipc';
import type { ScopeChatBody } from '@mempengy/shared/ipc/routing';
import { manifests, scopedEvents } from '@mempengy/shared/features/registry';
import { channelOf } from '@mempengy/shared/contrib';
import { decodePlaceId, encodePlaceId } from '@mempengy/shared/place-id';
import { eventRouting, type EventRouting } from '@mempengy/shared/ipc/event-routing';
import { mapIdArguments, routingOf } from '@mempengy/shared/place-rpc';

function unwrap(placeId: string, value: unknown): unknown {
  if (typeof value !== 'string') {
    return value;
  }

  const scoped = decodePlaceId(value);
  if (!scoped) {
    if (value) {
      throw new Error('Cannot use a local identifier on a cloud');
    }

    return value;
  }

  if (scoped.placeId !== placeId) {
    throw new Error('Cannot use an identifier from another cloud');
  }

  return scoped.id;
}

/** Unwrap only documented identifier arguments; ordinary text is never rewritten. */
export function remoteArguments(placeId: string, channel: string, args: unknown[]): unknown[] {
  return mapIdArguments(channel, args, (value) => unwrap(placeId, value));
}

const chatScopes = new Map(manifests.flatMap((manifest) => (manifest.scopeChatBody ? [[manifest.id, manifest.scopeChatBody] as const] : [])));

const scopeChatBody: ScopeChatBody = (feature, name, body, scope) => chatScopes.get(feature)?.(name, body, scope) ?? body;

/** Scope only the library objects a channel declares, leaving messages, paths and provider IDs untouched. */
export function remoteResult(placeId: string, channel: string, value: unknown): unknown {
  if (value === null || value === undefined) {
    return value;
  }

  const transform = routingOf(channel)?.result;

  return transform ? transform(value, (id) => encodePlaceId({ placeId, id }), scopeChatBody) : value;
}

/** Scope the IDs in an event from a cloud while leaving the message contents untouched. */
export function scopeRemoteEvent(placeId: string, channel: EventChannel, payload: unknown): unknown {
  const scope = (id: string) => encodePlaceId({ placeId, id });
  if (channel === 'contrib:event') {
    const event = payload as IpcEvents['contrib:event'];
    const transform = scopedEvents.get(channelOf(event.feature, event.name));

    return transform ? { ...event, payload: transform(event.payload, scope) } : event;
  }

  const { scopeEvent } = eventRouting[channel] as EventRouting<EventChannel>;

  return scopeEvent ? scopeEvent(payload as never, scope, scopeChatBody) : payload;
}
