// Reads the values of a managed provider's configuration file, and refuses what is not as it should be.
import type { Modality } from '@mempengy/shared/ipc';
import { validateModelHeaders } from './model-authorizer';

export interface ManagedModel {
  id: string;
  model: string;
  name: string;
  contextWindow?: number;
  capabilities?: { input?: Modality[]; tools?: boolean };
}

export function object(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`Invalid ${label}`);
  }

  return value as Record<string, unknown>;
}

export function string(value: unknown, label: string): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error(`Invalid ${label}`);
  }

  return value;
}

export function identifier(value: unknown, label: string): string {
  const result = string(value, label);
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(result)) {
    throw new Error(`Invalid ${label}`);
  }

  return result;
}

export function endpoint(value: unknown): string {
  const url = new URL(string(value, 'provider URL'));
  const isLoopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if ((url.protocol !== 'https:' && !(url.protocol === 'http:' && isLoopback)) || url.username || url.password || url.search || url.hash) {
    throw new Error('Invalid provider URL');
  }

  return url.toString().replace(/\/$/, '');
}

export function headers(value: unknown): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [name, raw] of Object.entries(value === undefined ? {} : object(value, 'headers'))) {
    if (typeof raw === 'string') {
      result[name] = raw;
    } else {
      const envName = string(object(raw, 'header reference').env, 'header environment variable');
      const secret = process.env[envName];
      if (secret === undefined) {
        throw new Error(`Missing header environment variable ${envName}`);
      }

      result[name] = secret;
    }
  }

  return validateModelHeaders(result);
}

export function models(value: unknown): ManagedModel[] {
  if (!Array.isArray(value) || !value.length) {
    throw new Error('Provider must have models');
  }

  const seen = new Set<string>();

  return value.map((raw) => {
    const entry = object(raw, 'model');
    const id = identifier(entry.id, 'model ID');
    if (seen.has(id)) {
      throw new Error(`Duplicate model ID ${id}`);
    }

    seen.add(id);
    const capabilities = entry.capabilities === undefined ? {} : object(entry.capabilities, 'model capabilities');
    if (
      capabilities.input !== undefined &&
      (!Array.isArray(capabilities.input) || capabilities.input.some((item) => !['text', 'image', 'audio', 'video', 'pdf'].includes(item)))
    ) {
      throw new Error('Invalid model input capabilities');
    }

    if (capabilities.tools !== undefined && typeof capabilities.tools !== 'boolean') {
      throw new Error('Invalid model tools capability');
    }

    if (entry.contextWindow !== undefined && (!Number.isSafeInteger(entry.contextWindow) || Number(entry.contextWindow) <= 0)) {
      throw new Error('Invalid model context window');
    }

    return {
      id,
      model: string(entry.model, 'upstream model'),
      name: string(entry.name, 'model name'),
      ...(entry.contextWindow === undefined ? {} : { contextWindow: Number(entry.contextWindow) }),
      capabilities: {
        ...(capabilities.input === undefined ? {} : { input: capabilities.input as Modality[] }),
        ...(capabilities.tools === undefined ? {} : { tools: capabilities.tools as boolean })
      }
    };
  });
}
