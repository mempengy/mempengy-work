import { AsyncLocalStorage } from 'node:async_hooks';
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import type { Cipher } from '../settings';
import { EventHub, type HostPlatform } from './types';

/**
 * Node.js cipher backed by an env-provided key (`PENGY_SECRET_KEY`) using AES-256-GCM.
 * When no key is configured, encryption reports unavailable so secrets stay in memory only.
 */
export function createNodeCipher(secretKey = process.env['PENGY_SECRET_KEY']): Cipher {
  const key = secretKey ? createHash('sha256').update(secretKey).digest() : null;

  return {
    available: () => key !== null,
    encrypt: (plainText: string) => {
      if (!key) {
        throw new Error('PENGY_SECRET_KEY is not configured.');
      }

      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', key, iv);
      const encrypted = Buffer.concat([cipher.update(plainText, 'utf8'), cipher.final()]);
      const tag = cipher.getAuthTag();

      return Buffer.concat([iv, tag, encrypted]).toString('base64');
    },
    decrypt: (encoded: string) => {
      if (!key) {
        throw new Error('PENGY_SECRET_KEY is not configured.');
      }

      const raw = Buffer.from(encoded, 'base64');
      const iv = raw.subarray(0, 12);
      const tag = raw.subarray(12, 28);
      const ciphertext = raw.subarray(28);
      const decipher = createDecipheriv('aes-256-gcm', key, iv);
      decipher.setAuthTag(tag);

      return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
    }
  };
}

/** Browser actions from an RPC belong to the requesting client. */
export const requestClient = new AsyncLocalStorage<string>();

export interface NodePlatformOptions {
  appVersion?: string;
  isPackaged?: boolean;
  secretKey?: string;
  events?: EventHub;
}

/** Electron-free HostPlatform implementation for standalone `mempengy-server` and tests. */
export function createNodePlatform(options: NodePlatformOptions = {}): { platform: HostPlatform; events: EventHub } {
  const events = options.events ?? new EventHub();
  const cipher = createNodeCipher(options.secretKey);

  const platform: HostPlatform = {
    surface: 'web',
    appVersion: options.appVersion ?? '0.1.0',
    isPackaged: options.isPackaged ?? false,
    cipher,
    openExternal: async (url: string) => {
      if (/^https?:\/\//.test(url)) {
        const clientId = requestClient.getStore();
        if (clientId) {
          events.push(clientId, 'app:openExternal', url);
        } else {
          events.broadcast('app:openExternal', url);
        }
      }
    },
    notify: () => undefined,
    broadcast: (channel, payload) => {
      events.broadcast(channel, payload);
    },
    push: (clientId, channel, payload) => events.push(clientId, channel, payload)
  };

  return { platform, events };
}
