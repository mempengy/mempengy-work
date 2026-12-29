import type { AgentEvent } from '@mempengy/shared/events';
import type { TState } from '@mempengy/shared/transcript';

/** Not saved: they describe the moment, and a chat rebuilt from its log goes without them. */
export const NOT_SAVED = new Set<AgentEvent['type']>([
  'tool_draft',
  'model_status',
  'workspace_status',
  'run_interrupted',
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
  'run_interrupted',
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
  /** False for a chat that something happened in before its history was read: its state holds only what came since. */
  hasHistory = true;
  constructor(
    public state: TState,
    public seq: number,
    /** Whose chat this is. Nobody else can read, drive or watch it. */
    readonly ownerId: string
  ) {}

  /** Working, or waiting on the user: its state exists nowhere else, so it stays in memory. */
  get busy() {
    return this.state.status === 'running' || this.state.status === 'approval';
  }
}
