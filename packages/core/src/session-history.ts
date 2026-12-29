import { fromItems } from '@mempengy/shared/transcript';
import type { ThreadStore } from './threads';
import type { ChatSession } from './session-events';
import type { TranscriptStore } from './transcript-store';

/** How often a chat's history is read again because the chat went on meanwhile. */
const HISTORY_ATTEMPTS = 3;

interface HistorySources {
  threads: Pick<ThreadStore, 'meta'>;
  transcripts: Pick<TranscriptStore, 'load'>;
  /** Waits for what is still being saved of the chat. */
  flush: () => Promise<void>;
}

/**
 * Reads the saved history into a chat that came into memory without it. What happens while it is read may or may not be in it, so it is
 * then read again; a chat too busy for that stays as it is until the next one who asks.
 */
export async function readHistory(threadId: string, session: ChatSession, { threads, transcripts, flush }: HistorySources): Promise<void> {
  for (let attempt = 0; attempt < HISTORY_ATTEMPTS; attempt++) {
    const { seq } = session;
    await flush();
    const [{ queue, usage }, items] = await Promise.all([threads.meta(threadId), transcripts.load(threadId)]);
    // Someone else who asked was first: what they read is in use, and may have been added to.
    if (session.hasHistory) {
      return;
    }

    if (session.seq === seq) {
      session.state = { ...fromItems(items, { isRunning: session.state.status === 'running' }), queue, usage };
      session.hasHistory = true;

      return;
    }
  }
}
