import { createHash } from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
import { readFileSync, statSync } from 'node:fs';
import { getConfig } from '@langchain/langgraph';

/**
 * What each file looked like when the agent last read or wrote it. Before it edits a file, the tools compare this with the file
 * now: if the user (or a command, or another chat) changed it in between, the edit is refused and the agent must read it again, so
 * a change made while the agent was working is never overwritten with text based on the old version.
 *
 * Kept per chat: what chat A read says nothing about what chat B has seen. A file counts as changed when its content changed; a
 * new modification time alone (a `touch`, a checkout of the same text) does not.
 */
interface Stamp {
  /** Modification time and size: equal means unchanged, without reading the file. */
  quick: string;
  /** Content hash, or null for a file too big to hash (then only `quick` is compared). */
  hash: string | null;
}

// oxlint-disable-next-line user-scopes/no-module-state -- keyed by chat and file, and a chat has one owner.
const stamps = new Map<string, Stamp>();
const MAX_HASHED = 2 * 1024 * 1024;

const chatScope = new AsyncLocalStorage<string>();

/**
 * Runs `work` as if inside the chat's run. A compute runtime has no run of its own: control sends the chat's id with each request and
 * the request runs here, so the record of what the chat has read is kept per chat on the machine that holds the files.
 */
export const runInChat = <Result>(chatId: string, work: () => Result): Result => chatScope.run(chatId, work);

/** The chat this code is running for, from the run's config. Empty outside a run (a test, a script). */
export function currentChatId(): string {
  const named = chatScope.getStore();
  if (named !== undefined) {
    return named;
  }

  try {
    const id = getConfig()?.configurable?.thread_id;

    return id ? String(id) : '';
  } catch {
    return '';
  }
}

const keyOf = (abs: string, thread: string) => `${thread || currentChatId()}\0${abs}`;

const stampOf = (abs: string): Stamp | null => {
  try {
    const stats = statSync(abs);
    if (!stats.isFile()) {
      return null;
    }

    const hash = stats.size <= MAX_HASHED ? createHash('sha1').update(readFileSync(abs)).digest('hex') : null;

    return { quick: `${stats.mtimeMs}:${stats.size}`, hash };
  } catch {
    return null;
  }
};

/** Records the file as the chat now knows it. `thread` is for callers that have the chat's id at hand; otherwise it is read from the run. */
export const noteFile = (abs: string, thread = '') => {
  const stamp = stampOf(abs);
  if (stamp) {
    stamps.set(keyOf(abs, thread), stamp);
  } else {
    stamps.delete(keyOf(abs, thread));
  }
};

/** A message for the agent when the file changed since it last saw it, or null when it is fine to edit. A file it never read has no stamp and passes. */
export function staleMessage(abs: string, shown: string, thread = ''): string | null {
  const before = stamps.get(keyOf(abs, thread));
  if (before === undefined) {
    return null;
  }

  const now = stampOf(abs);
  if (now && now.quick === before.quick) {
    return null;
  }

  // Same text under a new timestamp: not a change the agent could be missing. Remember the new stamp so the next check is quick.
  if (now && before.hash !== null && now.hash === before.hash) {
    stamps.set(keyOf(abs, thread), now);

    return null;
  }

  return `Error: '${shown}' changed since you last read it (someone else edited it). Read it again with read_file, then redo your edit.`;
}

/** A version only when this chat has a stamp and the file still matches it. Missing or uncertain state fails closed. */
export function currentFileVersion(abs: string, thread = ''): string | null {
  const key = keyOf(abs, thread);
  const before = stamps.get(key);
  if (!before) {
    return null;
  }

  const now = stampOf(abs);
  if (!now) {
    return null;
  }

  if (before.hash !== null && now.hash !== null) {
    if (before.hash !== now.hash) {
      return null;
    }

    // A touch does not change the version of the content the chat saw.
    stamps.set(key, now);

    return `hash:${now.hash}`;
  }

  if (before.quick === now.quick && before.hash === now.hash) {
    return `quick:${now.quick}`;
  }

  return null;
}

export const forgetStamps = () => stamps.clear();
