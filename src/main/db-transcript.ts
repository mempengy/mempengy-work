import { provisionalTitle } from '../shared/title';
import type { AgentEvent } from '../shared/events';
import type { Attachment } from '../shared/attachments';
import type { ThreadItem } from '../shared/ipc';
import { and, asc, desc, eq, gte, sql } from 'drizzle-orm';
import { items, threads } from './schema';
import type { TurnRecord } from './snapshots';
import { ThreadTable } from './db-base';

/** What was said in a chat: appending, reading back, and cutting it at an earlier message. */
export class ThreadTranscript extends ThreadTable {
  appendUser(
    threadId: string,
    text: string,
    {
      attachments = [],
      checkpointId,
      quiet = false,
      replyTo,
      focusHatId
    }: { attachments?: Attachment[]; checkpointId?: string | null; quiet?: boolean; replyTo?: string; focusHatId?: string } = {}
  ) {
    this.flush(threadId);
    const payload: { text: string; attachments?: Attachment[]; checkpointId?: string | null; quiet?: boolean; replyTo?: string; focusHatId?: string } = {
      text
    };
    if (focusHatId) {
      payload.focusHatId = focusHatId;
    }

    if (quiet) {
      payload.quiet = true;
    }

    if (replyTo) {
      payload.replyTo = replyTo;
    }

    if (attachments.length) {
      payload.attachments = attachments;
    }

    if (checkpointId !== undefined) {
      payload.checkpointId = checkpointId;
    }

    const id = this.insert(threadId, 'user', payload);
    // First message names the thread.
    const row = this.orm.select({ title: threads.title }).from(threads).where(eq(threads.id, threadId)).get();
    if (row?.title === 'New chat') {
      this.rename(threadId, provisionalTitle(text, attachments[0]?.name));
    }

    this.touch(threadId);

    return id;
  }

  /**
   * Remember what the folder looked like when this message was sent (`start`) or when its turn ended (`end`). Kept on the
   * message itself, so a rewind or a fork takes them along with it.
   */
  setTurnTrees(itemId: number, trees: Partial<TurnRecord>) {
    const row = this.orm
      .select({ json: items.json })
      .from(items)
      .where(and(eq(items.id, itemId), eq(items.kind, 'user')))
      .get();
    if (!row) {
      return;
    }

    const j = JSON.parse(row.json) as { turn?: Partial<TurnRecord> };
    const folders = { ...j.turn?.folders };
    for (const [folder, tree] of Object.entries(trees.folders ?? {})) {
      folders[folder] = { ...folders[folder], ...tree };
    }

    j.turn = {
      ...j.turn,
      ...Object.fromEntries(Object.entries(trees).filter(([, value]) => value !== undefined)),
      ...(Object.keys(folders).length ? { folders } : {})
    };
    this.orm
      .update(items)
      .set({ json: JSON.stringify(j) })
      .where(eq(items.id, itemId))
      .run();
  }

  /** What the folder looked like around one turn, or null when that message is gone. */
  turnOf(itemId: number): TurnRecord | null {
    const row = this.orm
      .select({ json: items.json })
      .from(items)
      .where(and(eq(items.id, itemId), eq(items.kind, 'user')))
      .get();
    if (!row) {
      return null;
    }

    const turn = (JSON.parse(row.json) as { turn?: Partial<TurnRecord> }).turn;

    return { ...turn, start: turn?.start ?? null, end: turn?.end ?? null };
  }

  /** The newest user message of a chat, which a turn that outlived the app belongs to. */
  latestUserItem(threadId: string): number | null {
    return (
      this.orm
        .select({ id: items.id })
        .from(items)
        .where(and(eq(items.threadId, threadId), eq(items.kind, 'user')))
        .orderBy(desc(items.id))
        .limit(1)
        .get()?.id ?? null
    );
  }

  /** What the folder looked like around every turn from the given user message (0-based) on. */
  turnsFrom(threadId: string, userIndex: number): (TurnRecord & { id: number })[] {
    this.flush(threadId);
    const rows = this.orm
      .select({ id: items.id, json: items.json })
      .from(items)
      .where(and(eq(items.threadId, threadId), eq(items.kind, 'user')))
      .orderBy(asc(items.id))
      .limit(10_000)
      .offset(Math.max(0, userIndex))
      .all();

    return rows.map((row) => {
      const turn = (JSON.parse(row.json) as { turn?: Partial<TurnRecord> }).turn;

      return { ...turn, id: row.id, start: turn?.start ?? null, end: turn?.end ?? null };
    });
  }

  /**
   * If the chat ends with one or more manual compactions (no user message, text or tool work after them),
   * returns the cut just before the earliest of them so a fork keeps the uncompacted conversation.
   */
  trailingCompactionCut(threadId: string): { beforeItemId: number; upToCheckpointId?: string | null } | null {
    this.flush(threadId);
    const rows = this.orm
      .select({ id: items.id, kind: items.kind, json: items.json })
      .from(items)
      .where(eq(items.threadId, threadId))
      .orderBy(desc(items.id))
      .all();
    let cut: { beforeItemId: number; upToCheckpointId?: string | null } | null = null;
    let inCompactRun = false;
    for (const row of rows) {
      if (row.kind !== 'event') {
        break;
      }

      const ev = JSON.parse(row.json) as { type?: string; checkpointId?: string | null };
      if (ev.type === 'run_end') {
        continue;
      }

      if (ev.type === 'compacted') {
        cut = { beforeItemId: row.id, upToCheckpointId: ev.checkpointId };
        inCompactRun = true;
        continue;
      }

      if (ev.type === 'thought' && inCompactRun) {
        continue;
      }

      if (ev.type === 'run_start' && inCompactRun && cut) {
        cut.beforeItemId = row.id;
        inCompactRun = false;
        continue;
      }

      break;
    }

    return cut;
  }

  /** Locate the Nth user message row (0-based) for a thread. */
  userRow(threadId: string, userIndex: number): { id: number; text: string; attachments?: Attachment[]; checkpointId?: string | null } | null {
    this.flush(threadId);
    if (userIndex < 0) {
      return null;
    }

    const row = this.orm
      .select({ id: items.id, json: items.json })
      .from(items)
      .where(and(eq(items.threadId, threadId), eq(items.kind, 'user')))
      .orderBy(asc(items.id))
      .limit(1)
      .offset(userIndex)
      .get();
    if (!row) {
      return null;
    }

    const j = JSON.parse(row.json) as { text: string; attachments?: Attachment[]; checkpointId?: string | null };

    return { id: row.id, text: j.text, attachments: j.attachments, checkpointId: j.checkpointId };
  }

  /** The expert the user was talking to once the Nth user message (0-based) was sent: null when that message went to nobody in particular, or there is no such message. */
  focusAfter(threadId: string, userIndex: number): string | null {
    this.flush(threadId);
    if (userIndex < 0) {
      return null;
    }

    const row = this.orm
      .select({ json: items.json })
      .from(items)
      .where(and(eq(items.threadId, threadId), eq(items.kind, 'user')))
      .orderBy(asc(items.id))
      .limit(1)
      .offset(userIndex)
      .get();

    return row ? ((JSON.parse(row.json) as { focusHatId?: string }).focusHatId ?? null) : null;
  }

  /** Delete the user message at `itemId` and every item after it in the thread. */
  truncateFromItem(threadId: string, itemId: number) {
    this.pending.delete(threadId);
    this.orm
      .delete(items)
      .where(and(eq(items.threadId, threadId), gte(items.id, itemId)))
      .run();
    this.touch(threadId);
  }

  /** Whether a saved transcript contains this text (an id), so a fork can tell which huddles it still has. */
  transcriptHas(threadId: string, text: string): boolean {
    this.flush(threadId);

    return !!this.orm
      .select({ id: items.id })
      .from(items)
      .where(and(eq(items.threadId, threadId), sql`instr(${items.json}, ${text}) > 0`))
      .limit(1)
      .get();
  }

  /** Swaps ids in a copied transcript for the ids of their copies (a huddle's marker points at the huddle it opened). */
  renameInTranscript(threadId: string, renames: Map<string, string>) {
    for (const [from, to] of renames) {
      this.orm
        .update(items)
        .set({ json: sql`replace(${items.json}, ${from}, ${to})` })
        .where(eq(items.threadId, threadId))
        .run();
    }
  }

  appendEvent(threadId: string, e: AgentEvent) {
    if (e.type === 'token' || e.type === 'thought') {
      const pending = this.pending.get(threadId);
      if (pending && pending.type === e.type && pending.ns.join('/') === e.ns.join('/') && pending.task === e.task) {
        pending.text += e.text;
      } else {
        this.flush(threadId);
        this.pending.set(threadId, { type: e.type, ns: e.ns, task: e.task, text: e.text });
      }

      return;
    }

    this.flush(threadId);
    this.insert(threadId, 'event', e);
    this.touch(threadId);
  }

  load(threadId: string): ThreadItem[] {
    this.flush(threadId);
    const rows = this.orm
      .select({ kind: items.kind, json: items.json, at: items.at })
      .from(items)
      .where(eq(items.threadId, threadId))
      .orderBy(asc(items.id))
      .all();

    return rows.map((row) =>
      row.kind === 'user'
        ? {
            kind: 'user',
            text: JSON.parse(row.json).text,
            attachments: JSON.parse(row.json).attachments,
            ...(JSON.parse(row.json).quiet ? { quiet: true } : {}),
            ...(JSON.parse(row.json).replyTo ? { replyTo: JSON.parse(row.json).replyTo } : {}),
            at: row.at
          }
        : { kind: 'event', event: JSON.parse(row.json), at: row.at }
    );
  }
}
