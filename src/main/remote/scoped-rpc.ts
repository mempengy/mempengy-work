import type { EventChannel, IpcEvents } from '../../shared/ipc';
import { scopedEvents } from '../../../contrib/shared';
import { channelOf } from '../../shared/contrib';
import { decodePlaceId, encodePlaceId } from '../../shared/place-id';
import { scopeAttachments, scopeQueue, scopeState } from '../../shared/ipc/routing';
import { mapIdArguments, routingOf } from '../../shared/place-rpc';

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

/** Scope only the library objects a channel declares, leaving messages, paths and provider IDs untouched. */
export function remoteResult(placeId: string, channel: string, value: unknown): unknown {
  if (value === null || value === undefined) {
    return value;
  }

  const transform = routingOf(channel)?.result;

  return transform ? transform(value, (id) => encodePlaceId({ placeId, id })) : value;
}

/** Scope the IDs in core events while leaving their message contents untouched. */
export function scopeRemoteEvent(placeId: string, channel: EventChannel, payload: unknown): unknown {
  if (channel === 'contrib:event') {
    const event = payload as IpcEvents['contrib:event'];

    const transform = scopedEvents.get(channelOf(event.feature, event.name));

    return transform ? { ...event, payload: transform(event.payload, (id) => encodePlaceId({ placeId, id })) } : event;
  }

  if (channel === 'chat:delta') {
    const event = payload as IpcEvents['chat:delta'];
    let item = event.item;
    if (item.kind === 'user') {
      item = { ...item, attachments: scopeAttachments((id) => encodePlaceId({ placeId, id }), item.attachments) };
    } else if (item.kind === 'queue') {
      item = { ...item, queue: scopeQueue((id) => encodePlaceId({ placeId, id }), item.queue) };
    } else if (item.kind === 'reset') {
      item = { ...item, state: scopeState((id) => encodePlaceId({ placeId, id }), item.state) };
    }

    return { ...event, item, threadId: encodePlaceId({ placeId, id: event.threadId }) };
  }

  if (channel === 'mcp:waiting') {
    const event = payload as IpcEvents['mcp:waiting'];

    return { ...event, threadId: encodePlaceId({ placeId, id: event.threadId }) };
  }

  if (channel === 'artifact:saved') {
    const event = payload as IpcEvents['artifact:saved'];

    return { ...event, threadId: encodePlaceId({ placeId, id: event.threadId }) };
  }

  if (channel === 'jobs:event') {
    const event = payload as IpcEvents['jobs:event'];

    return {
      ...event,
      job: { ...event.job, id: encodePlaceId({ placeId, id: event.job.id }), threadId: encodePlaceId({ placeId, id: event.job.threadId }) }
    };
  }

  return payload;
}
