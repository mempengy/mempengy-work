// What the loop sends to windows goes up the event connection, to one window or to all of the user's.
import { EventHub } from '../../platform/types';
import type { EventChannel, IpcEvents } from '@mempengy/shared/ipc';

export type SendEvent = (senderId: string | null, channel: string, payload: unknown) => void;

export class ContainerHub extends EventHub {
  constructor(private readonly send: SendEvent) {
    super();
  }

  override push<Channel extends EventChannel>(clientId: string, channel: Channel, payload: IpcEvents[Channel]): boolean {
    this.send(clientId, channel, payload);

    return true;
  }

  override broadcast<Channel extends EventChannel>(channel: Channel, payload: IpcEvents[Channel]): number {
    this.send(null, channel, payload);

    return 1;
  }

  override broadcastExcept<Channel extends EventChannel>(_excludedId: string, channel: Channel, payload: IpcEvents[Channel]): number {
    return this.broadcast(channel, payload);
  }

  override has(_clientId: string): boolean {
    return true;
  }
}
