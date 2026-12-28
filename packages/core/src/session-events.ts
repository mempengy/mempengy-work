import type { AgentEvent } from '@mempengy/shared/events';
import type { TState } from '@mempengy/shared/transcript';
import { currentOwnerId } from './ownership';

/** Not saved: they describe the moment, and a chat rebuilt from its log goes without them. */
export const NOT_SAVED = new Set<AgentEvent['type']>([
  'tool_draft',
  'model_status',
  'workspace_status',
  'message_draft',
  'artifact_draft',
  'artifact_changed',
  'usage',
  'compacting',
  'summary_token',
  'title'
]);
/** Not part of the transcript at all: shown once to whoever is looking. */
export const TRANSIENT = new Set<AgentEvent['type']>([
  'tool_draft',
  'model_status',
  'workspace_status',
  'message_draft',
  'artifact_draft',
  'artifact_changed',
  'title'
]);

/** A feature's event that describes the moment: shown once, kept nowhere. */
export const isMoment = (event: AgentEvent): boolean => event.type === 'feature' && !!event.isMoment;

/** One chat's live state, owned by the main process. Windows only ever see copies of it. */
export class ChatSession {
  lastUsed = Date.now();
  /** Whose chat this is, taken from the request that opened it. Nobody else can read, drive or watch it. */
  readonly ownerId = currentOwnerId();
  constructor(
    public state: TState,
    public seq: number
  ) {}

  /** Working, or waiting on the user: its state exists nowhere else, so it stays in memory. */
  get busy() {
    return this.state.status === 'running' || this.state.status === 'approval';
  }
}
