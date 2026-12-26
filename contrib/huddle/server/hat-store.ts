import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { PRESET_HATS, SHORT_LIMIT, type Hat } from '../common/hats';
import { type AvatarLook, DEFAULT_PERSONA, guessField, type HatInput, pickLook } from '../../../src/feature-api/shared';
import type { HuddleTeam } from '../common/types';
import { huddleCopy } from '../copy';

const fail = (msg: string): never => {
  throw new Error(msg);
};

interface RawHatRow {
  id: string;
  name: string;
  initials: string;
  color: number;
  short: string;
  prompt: string;
  avatar: string | null;
  model: string | null;
  created_at: number;
}

interface RawChatHatRow {
  id: string;
  thread_id: string;
  name: string;
  initials: string;
  color: number;
  short: string;
  prompt: string;
  avatar: string | null;
  created_at: number;
}

interface RawTeamRow {
  id: string;
  name: string;
  hat_ids: string;
  created_at: number;
}

/** The user's own experts. Presets are never stored here: a custom id is always new, so it cannot take a preset's place. */
export class HatStore {
  constructor(
    private readonly db: DatabaseSync,
    private readonly personaName: () => string = () => DEFAULT_PERSONA
  ) {}

  /** An @ name finds one of them: an expert with the agent's name could not be told apart from it. */
  assertNotPersona(name: string): void {
    if (name.toLowerCase() === this.personaName().toLowerCase()) {
      fail(huddleCopy.expertErrors.personaName(name));
    }
  }

  list(): Hat[] {
    const rows = this.db.prepare('SELECT * FROM hats ORDER BY created_at ASC').all() as unknown as RawHatRow[];

    return rows.map(toHat);
  }

  get(id: string): Hat | undefined {
    const row = this.db.prepare('SELECT * FROM hats WHERE id = ?').get(id) as unknown as RawHatRow | undefined;

    return row ? toHat(row) : undefined;
  }

  /** Makes a new expert, or changes one the user made. Presets cannot be changed. */
  save(input: HatInput): Hat {
    const row = cleanHat(input);
    if (input.id && PRESET_HATS.some((hat) => hat.id === input.id)) {
      fail(huddleCopy.expertErrors.presetReadOnly);
    }

    this.assertNotPersona(row.name);

    const model = input.model || null;
    if (input.id && this.get(input.id)) {
      this.db
        .prepare('UPDATE hats SET name = ?, initials = ?, color = ?, short = ?, prompt = ?, avatar = ?, model = ? WHERE id = ?')
        .run(row.name, row.initials, row.color, row.short, row.prompt, row.avatar, model, input.id);

      return this.get(input.id)!;
    }

    const id = `custom-${randomUUID().slice(0, 8)}`;
    this.db
      .prepare('INSERT INTO hats (id, name, initials, color, short, prompt, avatar, model, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, row.name, row.initials, row.color, row.short, row.prompt, row.avatar, model, Date.now());

    return this.get(id)!;
  }

  remove(id: string): void {
    if (PRESET_HATS.some((hat) => hat.id === id)) {
      fail(huddleCopy.expertErrors.presetKeep);
    }

    this.db.prepare('DELETE FROM hats WHERE id = ?').run(id);
  }
}

/** Checks an expert's fields and returns them as stored. Shared by the user's own experts and the ones a chat hatches. */
function cleanHat(input: HatInput) {
  const name = input.name.trim();
  const prompt = input.prompt.trim();
  if (!name) {
    fail(huddleCopy.expertErrors.needName);
  }

  if (name.length > 40) {
    fail(huddleCopy.expertErrors.nameLimit);
  }

  const short = input.short.trim();
  if (short.length > SHORT_LIMIT) {
    fail(huddleCopy.expertErrors.shortLimit(SHORT_LIMIT));
  }

  if (!prompt) {
    fail(huddleCopy.expertErrors.needPrompt);
  }

  if (!Number.isInteger(input.color) || input.color < 2 || input.color > 8) {
    fail(huddleCopy.expertErrors.pickColour);
  }

  const initials = (
    input.initials?.trim() ||
    name
      .split(/\s+/)
      .map((word) => word[0])
      .join('')
      .slice(0, 2)
  )
    .toUpperCase()
    .slice(0, 3);

  return {
    name,
    initials,
    color: input.color,
    short,
    prompt,
    avatar: input.avatar ? JSON.stringify(input.avatar) : null
  };
}

/** Descriptions were once cut off at this many characters, even in the middle of a word. */
const OLD_SHORT_LIMIT = 80;

/** The saved description. One that was cut off by the old limit is shown up to its last whole word. */
function shortOf({ short }: { short: string }): string {
  const isCutOff = short.length === OLD_SHORT_LIMIT && !/[.!?…]$/.test(short);

  return isCutOff ? `${short.slice(0, short.lastIndexOf(' ')).replace(/[\s,;:–—-]+$/, '')}…` : short;
}

/** The saved look. An expert saved without one gets a look from its name, the same every time it is read. */
function lookOf(row: { name: string; short: string; avatar: string | null }): AvatarLook {
  return row.avatar ? (JSON.parse(row.avatar) as AvatarLook) : pickLook(guessField(row.name, row.short), row.name);
}

function toHat(row: RawHatRow): Hat {
  return {
    id: row.id,
    name: row.name,
    initials: row.initials,
    color: row.color,
    short: shortOf(row),
    prompt: row.prompt,
    model: row.model,
    avatar: lookOf(row)
  };
}

/**
 * Experts the facilitator hatched for one chat. They are kept in the chat, so they can be mentioned again for as long as it exists,
 * and the user can make one permanent.
 */
export class ChatHatStore {
  constructor(
    private readonly db: DatabaseSync,
    private readonly custom: HatStore
  ) {}

  list(threadId: string): Hat[] {
    const rows = this.db.prepare('SELECT * FROM chat_hats WHERE thread_id = ? ORDER BY created_at ASC').all(threadId) as unknown as RawChatHatRow[];

    return rows.map(toChatHat);
  }

  /** The hatched experts of every chat. */
  listAll(): Hat[] {
    const rows = this.db.prepare('SELECT * FROM chat_hats').all() as unknown as RawChatHatRow[];

    return rows.map(toChatHat);
  }

  get(threadId: string, id: string): Hat | undefined {
    const row = this.db.prepare('SELECT * FROM chat_hats WHERE thread_id = ? AND id = ?').get(threadId, id) as unknown as RawChatHatRow | undefined;

    return row ? toChatHat(row) : undefined;
  }

  /** Gives a copy of the chat the same hatched experts, under new ids. Returns old id to new id. */
  copyThread(fromThreadId: string, toThreadId: string): Map<string, string> {
    const map = new Map<string, string>();
    const rows = this.db.prepare('SELECT * FROM chat_hats WHERE thread_id = ? ORDER BY created_at ASC').all(fromThreadId) as unknown as RawChatHatRow[];
    const insert = this.db.prepare(
      'INSERT INTO chat_hats (id, thread_id, name, initials, color, short, prompt, avatar, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
    );
    this.db.exec('BEGIN IMMEDIATE');
    try {
      for (const row of rows) {
        const id = `hatched-${randomUUID().slice(0, 8)}`;
        insert.run(id, toThreadId, row.name, row.initials, row.color, row.short, row.prompt, row.avatar, row.created_at);
        map.set(row.id, id);
      }

      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }

    return map;
  }

  /** Hatches an expert for the chat. Names stay unique across presets, the user's experts and the chat's own, so a name finds one expert. */
  create(threadId: string, input: HatInput, limit: number): Hat {
    const row = cleanHat(input);
    this.custom.assertNotPersona(row.name);
    const taken = [...PRESET_HATS, ...this.custom.list(), ...this.list(threadId)].some((hat) => hat.name.toLowerCase() === row.name.toLowerCase());
    if (taken) {
      fail(huddleCopy.expertErrors.nameTaken(row.name));
    }

    if (this.list(threadId).length >= limit) {
      fail(`This chat has hatched ${limit} experts, the most it may. Use one of them, or ask the user to raise the limit in Settings.`);
    }

    const id = `hatched-${randomUUID().slice(0, 8)}`;
    this.db
      .prepare('INSERT INTO chat_hats (id, thread_id, name, initials, color, short, prompt, avatar, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, threadId, row.name, row.initials, row.color, row.short, row.prompt, row.avatar, Date.now());

    return this.get(threadId, id)!;
  }

  /**
   * Makes a hatched expert one of the user's own. The members that wear it in this chat's huddles move to the new one, and the hatched
   * copy is dropped, so a name stays one expert.
   */
  promote(threadId: string, id: string): Hat {
    const hatched = this.get(threadId, id);
    if (!hatched) {
      fail(huddleCopy.expertErrors.notHatched);
    }

    const hat = hatched!;
    const clash = [...PRESET_HATS, ...this.custom.list()].some((existing) => existing.name.toLowerCase() === hat.name.toLowerCase());
    if (clash) {
      fail(huddleCopy.expertErrors.nameClash(hat.name));
    }

    const saved = this.custom.save({
      name: hat.name,
      initials: hat.initials,
      color: hat.color,
      short: hat.short,
      prompt: hat.prompt,
      avatar: hat.avatar,
      model: null
    });
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db
        .prepare('UPDATE huddle_members SET hat_id = ? WHERE hat_id = ? AND huddle_id IN (SELECT id FROM huddles WHERE thread_id = ?)')
        .run(saved.id, id, threadId);
      this.db.prepare('DELETE FROM chat_hats WHERE id = ?').run(id);
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }

    return saved;
  }
}

function toChatHat(row: RawChatHatRow): Hat {
  return {
    id: row.id,
    name: row.name,
    initials: row.initials,
    color: row.color,
    short: shortOf(row),
    prompt: row.prompt,
    hatched: true,
    avatar: lookOf(row)
  };
}

/** Finds an expert by id: a preset first, then one hatched in the chat (when it is named), then the user's own. */
export function hatLookup(store: HatStore, chat?: ChatHatStore): (id: string, threadId?: string) => Hat | undefined {
  return (id, threadId) => PRESET_HATS.find((hat) => hat.id === id) ?? (threadId ? chat?.get(threadId, id) : undefined) ?? store.get(id);
}

/** The saved teams of experts. */
export class TeamStore {
  constructor(private readonly db: DatabaseSync) {}

  list(): HuddleTeam[] {
    const rows = this.db.prepare('SELECT * FROM huddle_teams ORDER BY created_at ASC').all() as unknown as RawTeamRow[];

    return rows.map(toTeam);
  }

  /** Saves a team by its id, or makes a new one. At least one expert is needed. */
  save(input: { id?: string; name: string; hatIds: string[] }): HuddleTeam {
    const name = input.name.trim();
    if (!name) {
      fail(huddleCopy.expertErrors.teamName);
    }

    if (!input.hatIds.length) {
      fail(huddleCopy.expertErrors.teamMembers);
    }

    const hatIds = JSON.stringify([...new Set(input.hatIds)]);
    if (input.id) {
      const found = this.db.prepare('SELECT * FROM huddle_teams WHERE id = ?').get(input.id) as unknown as RawTeamRow | undefined;
      if (found) {
        this.db.prepare('UPDATE huddle_teams SET name = ?, hat_ids = ? WHERE id = ?').run(name, hatIds, input.id);

        return toTeam({ ...found, name, hat_ids: hatIds });
      }
    }

    const id = `team-${randomUUID().slice(0, 8)}`;
    const now = Date.now();
    this.db.prepare('INSERT INTO huddle_teams (id, name, hat_ids, created_at) VALUES (?, ?, ?, ?)').run(id, name, hatIds, now);

    return toTeam({ id, name, hat_ids: hatIds, created_at: now });
  }

  remove(id: string): void {
    this.db.prepare('DELETE FROM huddle_teams WHERE id = ?').run(id);
  }
}

function toTeam(row: RawTeamRow): HuddleTeam {
  return { id: row.id, name: row.name, hatIds: JSON.parse(row.hat_ids) as string[] };
}
