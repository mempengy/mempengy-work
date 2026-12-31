import type { EventChannel, IpcEvents } from '@mempengy/shared/ipc';
import { manifests, scopedEvents } from '@mempengy/shared/features/registry';
import { channelOf } from '@mempengy/shared/contrib';
import { decodePlaceId, encodePlaceId } from '@mempengy/shared/place-id';
import { eventRouting, type EventRouting } from '@mempengy/shared/ipc/event-routing';
import { mapIdArguments, routingOf } from '@mempengy/shared/place-rpc';
import type { TState } from '@mempengy/shared/transcript';
import type { AgentEvent } from '@mempengy/shared/events';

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

type Scope = (id: string) => string;

function scopeChatEvent(event: AgentEvent, scope: Scope): AgentEvent {
  if (event.type !== 'feature') {
    return event;
  }

  const transform = chatScopes.get(event.feature);

  return transform ? { ...event, body: transform(event.name, event.body, scope) } : event;
}

function scopeChatState(state: TState, scope: Scope): TState {
  return {
    ...state,
    blocks: state.blocks.map((block) => {
      if (block.kind !== 'feature') {
        return block;
      }

      const transform = chatScopes.get(block.feature);

      return transform ? { ...block, body: transform(block.name, block.body, scope) } : block;
    }),
    ...(state.subs ? { subs: Object.fromEntries(Object.entries(state.subs).map(([id, sub]) => [id, scopeChatState(sub, scope)])) } : {})
  };
}

/** Scope only the library objects a channel declares, leaving messages, paths and provider IDs untouched. */
export function remoteResult(placeId: string, channel: string, value: unknown): unknown {
  if (value === null || value === undefined) {
    return value;
  }

  const transform = routingOf(channel)?.result;

  const scope = (id: string) => encodePlaceId({ placeId, id });
  const result = transform ? transform(value, scope) : value;
  if (channel === 'chat:snapshot') {
    const snapshot = result as IpcEvents['chat:delta'] & { state: TState };

    return { ...snapshot, state: scopeChatState(snapshot.state, scope) };
  }

  if (channel === 'threads:load') {
    return (result as { kind: string; event: AgentEvent }[]).map((item) =>
      item.kind === 'event' ? { ...item, event: scopeChatEvent(item.event, scope) } : item
    );
  }

  return result;
}

/** Scope the IDs in an event from a cloud while leaving the message contents untouched. */
export function scopeRemoteEvent(placeId: string, channel: EventChannel, payload: unknown): unknown {
  const scope = (id: string) => encodePlaceId({ placeId, id });
  if (channel === 'contrib:event') {
    const event = payload as IpcEvents['contrib:event'];
    const transform = scopedEvents.get(channelOf(event.feature, event.name));

    return transform ? { ...event, payload: transform(event.payload, scope) } : event;
  }

  if (channel === 'chat:delta') {
    const delta = payload as IpcEvents['chat:delta'];
    const scoped = eventRouting['chat:delta'].scopeEvent!(delta, scope);
    if (scoped.item.kind === 'event') {
      return { ...scoped, item: { ...scoped.item, event: scopeChatEvent(scoped.item.event, scope) } };
    }

    if (scoped.item.kind === 'reset') {
      return { ...scoped, item: { ...scoped.item, state: scopeChatState(scoped.item.state, scope) } };
    }

    return scoped;
  }

  const { scopeEvent } = eventRouting[channel] as EventRouting<EventChannel>;

  return scopeEvent ? scopeEvent(payload as never, scope) : payload;
}
