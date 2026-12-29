import { randomUUID } from 'node:crypto';
import type { HuddleRecords } from './records';
import { type AvatarLook, DEFAULT_PERSONA, guessField, type HatInput, pickLook } from '@mempengy/shared/feature-api/shared';
import { PRESET_HATS, SHORT_LIMIT, type Hat } from '@mempengy/shared/features/huddle/common/hats';
import type { HuddleTeam } from '@mempengy/shared/features/huddle/common/types';
import { huddleCopy } from '@mempengy/shared/features/huddle/copy';
import type { ChatHatsTable, HatsTable, HuddleTeamsTable } from './db-types';

const fail = (message: string): never => {
  throw new Error(message);
};

/** A new id. Every user's rows share a table, so it has to be one that no other user or process makes. */
const newId = (kind: 'custom' | 'hatched' | 'team') => `${kind}-${randomUUID().replaceAll('-', '').slice(0, 20)}`;

/** The user's own experts. Presets are never stored here: a custom id is always new, so it cannot take a preset's place. */
export class HatStore {
  constructor(
    private readonly records: HuddleRecords,
    private readonly personaName: () => string = () => DEFAULT_PERSONA
  ) {}

  /** An @ name finds one of them: an expert with the agent's name could not be told apart from it. */
  assertNotPersona(name: string): void {
    if (name.toLowerCase() === this.personaName().toLowerCase()) {
      fail(huddleCopy.expertErrors.personaName(name));
    }
  }

  list(): Hat[] {
    const rows = this.records.rows.hats;

    return rows.map(toHat);
  }

  get(id: string): Hat | undefined {
    const row = this.records.rows.hats.find((item) => item.id === id);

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
    const previous = this.records.rows.hats.find((item) => item.id === input.id);
    const saved = { ...row, id: previous?.id ?? newId('custom'), model, created_at: previous?.created_at ?? Date.now() };
    if (previous) {
      Object.assign(previous, saved);
      this.records.write((tx) => tx.updateTable('hats').set(saved).where('id', '=', saved.id).execute());
    } else {
      this.records.rows.hats.push(saved);
      this.records.write((tx) => tx.insertInto('hats').values(saved).execute());
    }

    return toHat(saved);
  }

  remove(id: string): void {
    if (PRESET_HATS.some((hat) => hat.id === id)) {
      fail(huddleCopy.expertErrors.presetKeep);
    }

    this.records.rows.hats = this.records.rows.hats.filter((row) => row.id !== id);
    this.records.write((tx) => tx.deleteFrom('hats').where('id', '=', id).execute());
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

function toHat(row: HatsTable): Hat {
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
    private readonly records: HuddleRecords,
    private readonly custom: HatStore
  ) {}

  list(threadId: string): Hat[] {
    const rows = this.records.rows.chatHats.filter((row) => row.thread_id === threadId);

    return rows.map(toChatHat);
  }

  /** The hatched experts of every chat. */
  listAll(): Hat[] {
    const rows = this.records.rows.chatHats;

    return rows.map(toChatHat);
  }

  get(threadId: string, id: string): Hat | undefined {
    const row = this.records.rows.chatHats.find((item) => item.thread_id === threadId && item.id === id);

    return row ? toChatHat(row) : undefined;
  }

  /** Gives a copy of the chat the same hatched experts, under new ids. Returns old id to new id. */
  copyThread(fromThreadId: string, toThreadId: string): Map<string, string> {
    const map = new Map<string, string>();
    const rows = this.records.rows.chatHats.filter((row) => row.thread_id === fromThreadId);
    const copies = rows.map((row) => {
      const id = newId('hatched');
      map.set(row.id, id);

      return { ...row, id, thread_id: toThreadId };
    });
    if (copies.length) {
      this.records.rows.chatHats.push(...copies);
      this.records.write((tx) => tx.insertInto('chat_hats').values(copies).execute());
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

    const id = newId('hatched');
    const saved = { ...row, id, thread_id: threadId, created_at: Date.now() };
    this.records.rows.chatHats.push(saved);
    this.records.write((tx) => tx.insertInto('chat_hats').values(saved).execute());

    return toChatHat(saved);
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
    const huddleIds = this.records.rows.huddles.filter((row) => row.thread_id === threadId).map((row) => row.id);
    for (const member of this.records.rows.members) {
      if (member.hat_id === id && huddleIds.includes(member.huddle_id)) {
        member.hat_id = saved.id;
      }
    }

    this.records.rows.chatHats = this.records.rows.chatHats.filter((row) => row.id !== id);
    this.records.write(async (tx) => {
      if (huddleIds.length > 0) {
        await tx.updateTable('huddle_members').set({ hat_id: saved.id }).where('hat_id', '=', id).where('huddle_id', 'in', huddleIds).execute();
      }

      await tx.deleteFrom('chat_hats').where('id', '=', id).execute();
    });

    return saved;
  }
}

function toChatHat(row: ChatHatsTable): Hat {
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
  constructor(private readonly records: HuddleRecords) {}

  list(): HuddleTeam[] {
    const rows = this.records.rows.teams;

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
      const found = this.records.rows.teams.find((item) => item.id === input.id);
      if (found) {
        Object.assign(found, { name, hat_ids: hatIds });
        this.records.write((tx) => tx.updateTable('huddle_teams').set({ name, hat_ids: hatIds }).where('id', '=', found.id).execute());

        return toTeam({ ...found, name, hat_ids: hatIds });
      }
    }

    const id = newId('team');
    const now = Date.now();
    const saved = { id, name, hat_ids: hatIds, created_at: now };
    this.records.rows.teams.push(saved);
    this.records.write((tx) => tx.insertInto('huddle_teams').values(saved).execute());

    return toTeam({ id, name, hat_ids: hatIds, created_at: now });
  }

  remove(id: string): void {
    this.records.rows.teams = this.records.rows.teams.filter((row) => row.id !== id);
    this.records.write((tx) => tx.deleteFrom('huddle_teams').where('id', '=', id).execute());
  }
}

function toTeam(row: HuddleTeamsTable): HuddleTeam {
  return { id: row.id, name: row.name, hatIds: JSON.parse(row.hat_ids) as string[] };
}
