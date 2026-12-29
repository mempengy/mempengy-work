import type { Cipher } from '../settings';
import { currentAudience } from '../ownership';
import type { EventChannel, IpcEvents } from '@mempengy/shared/ipc';

export type HostSurface = 'electron' | 'web';

/** Platform abstraction so core runtime and IPC handlers can run in Electron or plain Node.js. */
export interface HostPlatform {
  readonly surface: HostSurface;
  readonly appVersion: string;
  readonly isPackaged: boolean;
  readonly cipher: Cipher;
  openExternal(url: string): Promise<void>;
  openPath?(targetPath: string): Promise<string>;
  revealPath?(targetPath: string): void;
  notify(title: string, body: string): void;
  pickFolder?(): Promise<string | null>;
  pickSavePath?(defaultPath: string): Promise<string | null>;
  onSleep?(listener: () => void): () => void;
  onResume?(listener: () => void): () => void;
  broadcast<Channel extends EventChannel>(channel: Channel, payload: IpcEvents[Channel]): void;
  push<Channel extends EventChannel>(clientId: string, channel: Channel, payload: IpcEvents[Channel]): boolean;
}

export interface EventClient {
  id: string;
  /** The user this client signed in as. A client with none (Desktop, the single-user server) hears everything sent in a user's name. */
  ownerId?: string;
  send(channel: EventChannel, payload: unknown): boolean;
}

/** Transport-agnostic event fan-out shared by Electron windows and WebSocket clients. */
export class EventHub {
  private readonly clients = new Map<string, EventClient>();
  private readonly disconnectListeners = new Set<(clientId: string) => void>();

  onDisconnect(listener: (clientId: string) => void): () => void {
    this.disconnectListeners.add(listener);

    return () => {
      this.disconnectListeners.delete(listener);
    };
  }

  register(client: EventClient): () => void {
    this.clients.set(client.id, client);

    return () => {
      if (this.clients.get(client.id) === client) {
        this.clients.delete(client.id);
        for (const listener of this.disconnectListeners) {
          listener(client.id);
        }
      }
    };
  }

  push<Channel extends EventChannel>(clientId: string, channel: Channel, payload: IpcEvents[Channel]): boolean {
    const client = this.clients.get(clientId);
    // A client is named by whoever asks to reach it, so a user's work only reaches that user's clients.
    if (!client || !this.isAudience(client)) {
      return false;
    }

    return client.send(channel, payload);
  }

  broadcast<Channel extends EventChannel>(channel: Channel, payload: IpcEvents[Channel]): number {
    let delivered = 0;
    for (const [id, client] of this.clients) {
      if (!this.isAudience(client)) {
        continue;
      }

      if (client.send(channel, payload)) {
        delivered++;
      } else {
        this.clients.delete(id);
      }
    }

    return delivered;
  }

  broadcastExcept<Channel extends EventChannel>(excludedId: string, channel: Channel, payload: IpcEvents[Channel]): number {
    let delivered = 0;
    for (const [id, client] of this.clients) {
      if (id === excludedId || !this.isAudience(this.clients.get(id)!)) {
        continue;
      }

      if (client.send(channel, payload)) {
        delivered++;
      } else {
        this.clients.delete(id);
      }
    }

    return delivered;
  }

  /** Something sent while acting for one user reaches that user's clients only. */
  private isAudience(client: EventClient): boolean {
    const audience = currentAudience();

    return !audience || !client.ownerId || client.ownerId === audience.ownerId;
  }

  has(clientId: string): boolean {
    return this.clients.has(clientId);
  }

  get size(): number {
    return this.clients.size;
  }
}
