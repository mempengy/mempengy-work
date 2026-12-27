import type { PublicSettings } from './settings';
import type { HostCapability } from '../places';

/**
 * What became of a message: it went to the agent, waits for it, or a feature took it instead (`taken`). `queueFull` and `notSent` (no model, or the
 * chat's folder is gone: the chat shows why) were not taken, so the composer keeps the message.
 */
export type SubmitResult = 'sent' | 'queued' | 'taken' | 'queueFull' | 'notSent';

/** A folder to open in Code mode, and the code projects already on it. */
export interface OpenRequest {
  folder: string;
  projectIds: string[];
}

/** The `mempengy` shell command: whether it is installed, and why it cannot be. */
export interface CliStatus {
  /** `elsewhere`: a link to something else holds its place. `blocked`: a file does, which is never overwritten. */
  state: 'installed' | 'missing' | 'elsewhere' | 'blocked' | 'unavailable' | 'unsupported';
  /** Where the command goes. */
  path: string;
}

/** A provider that was connected. `warning` says what did not work although it was saved. */
export interface Connected {
  settings: PublicSettings;
  warning?: string;
}

/** Execution environment and capabilities advertised by the host (Desktop or Web Server). */
export interface AppEnvironment {
  surface: 'electron' | 'web';
  platform: string;
  capabilities: HostCapability[];
  appVersion: string;
}
