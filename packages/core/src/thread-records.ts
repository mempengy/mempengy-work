// What rewinding, side chats and deleting do to the kept data alone. A process with no agent does these (the control plane, for a user
// with no container running), and `ThreadService` builds on them where the agent is.
import type { Attachment } from '@mempengy/shared/attachments';
import type { SideChatSource, ThreadRow } from '@mempengy/shared/ipc';
import { copy as catalog } from '@mempengy/themes/active';
import type { SessionStore } from './sessions';
import type { ThreadStore } from './threads';
import type { TranscriptStore } from './transcript-store';

export interface RecordDeps {
  threads: Pick<ThreadStore, 'get' | 'fork' | 'rewind' | 'delete' | 'sideChats'>;
  transcripts: Pick<TranscriptStore, 'userRow' | 'forget'>;
  sessions: Pick<SessionStore, 'flush' | 'rewound' | 'drop'>;
}

/** What a user message's position in a chat turns into: where to cut the saved transcript, and the agent state to cut it at. */
export interface Cut {
  row?: { id: number; text: string; attachments?: Attachment[] };
  beforeItemId?: number;
  upToCheckpointId?: string | null;
}

/** What to say when a message cannot be used as a starting point. */
export interface Wording {
  missing: string;
  noCheckpoint: string;
}

export const REWIND_WORDING = (): Wording => ({ missing: catalog.system.chats.messageNotFound, noCheckpoint: catalog.system.chats.noRewindPoint });

/** The 0-based user message, as a place to cut the transcript and the saved agent state. The first message has no checkpoint: cutting there empties the chat. */
export async function cutAt({ transcripts }: Pick<RecordDeps, 'transcripts'>, id: string, userIndex: number, say: Wording): Promise<Cut> {
  const row = await transcripts.userRow(id, userIndex);
  if (!row) {
    throw new Error(say.missing);
  }

  if (userIndex > 0 && row.checkpointId === undefined) {
    throw new Error(say.noCheckpoint);
  }

  return { row, beforeItemId: row.id, upToCheckpointId: userIndex === 0 ? null : (row.checkpointId ?? null) };
}

/** Removes what is after the cut from the data. */
export async function cutRecords({ threads, transcripts, sessions }: RecordDeps, id: string, cut: Cut): Promise<void> {
  // What is still on its way to the chat would otherwise land after the cut.
  transcripts.forget(id);
  await sessions.flush(id);
  await threads.rewind(id, { itemId: cut.row!.id, upToCheckpointId: cut.upToCheckpointId ?? null });
}

/** Goes back to just before the given user message, which is returned for editing, in the data only. */
export async function rewindRecords(deps: RecordDeps, id: string, userIndex: number): Promise<{ text: string; attachments?: Attachment[] }> {
  const cut = await cutAt(deps, id, userIndex, REWIND_WORDING());
  await cutRecords(deps, id, cut);
  await deps.sessions.rewound(id);

  return { text: cut.row!.text, attachments: cut.row!.attachments };
}

/** Removes a chat and its side chats from the data. Chats that features ran for it are removed by their owner's next look for orphans. */
export async function deleteRecords(deps: RecordDeps, id: string): Promise<void> {
  for (const { thread } of await deps.threads.sideChats(id)) {
    await deleteRecords(deps, thread.id);
  }

  deps.sessions.drop(id);
  await deps.sessions.flush(id);
  await deps.threads.delete(id);
}

/** A chat on the side, started from a point in this one, that shares its documents but not its future. */
export async function createSideChat(deps: RecordDeps, id: string, userIndex: number | undefined, source: SideChatSource): Promise<ThreadRow> {
  const clean = {
    type: source.type,
    label: source.label.replace(/\s+/g, ' ').trim().slice(0, 180) || catalog.system.chats.conversation,
    quote: source.quote.trim().slice(0, 2000)
  };
  if (!['chat', 'doc', 'general'].includes(clean.type)) {
    throw new Error(catalog.system.chats.badSideSource);
  }

  const cut =
    userIndex === undefined
      ? {}
      : await cutAt(deps, id, userIndex, { missing: catalog.system.chats.pointGone, noCheckpoint: catalog.system.chats.noSidePoint });
  if (!(await deps.threads.get(id))) {
    throw new Error(catalog.system.chats.conversationNotFound);
  }

  const { chat } = await deps.threads.fork(id, {
    title: catalog.system.chats.sideTitle(clean.label.slice(0, 42)),
    titleSource: 'provisional',
    upToCheckpointId: cut.upToCheckpointId,
    sideSource: clean
  });

  return chat;
}
