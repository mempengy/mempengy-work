import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { and, asc, eq } from 'drizzle-orm'
import { orm } from '../migrations'
import { hats, huddleTeams } from '../schema'
import { PRESET_HATS, type Hat } from '../../shared/huddle/hats'
import type { HatInput, HuddleTeam } from '../../shared/ipc'

const fail = (msg: string): never => {
  throw new Error(msg)
}

/** The user's own experts. Presets are never stored here: a custom id is always new, so it cannot take a preset's place. */
export class HatStore {
  private orm: ReturnType<typeof orm>

  constructor(db: DatabaseSync) {
    this.orm = orm(db)
  }

  list(): Hat[] {
    return this.orm.select().from(hats).orderBy(asc(hats.createdAt)).all().map(toHat)
  }

  get(id: string): Hat | undefined {
    const row = this.orm.select().from(hats).where(eq(hats.id, id)).get()
    return row ? toHat(row) : undefined
  }

  /** Makes a new expert, or changes one the user made. Presets cannot be changed. */
  save(input: HatInput): Hat {
    const name = input.name.trim()
    const prompt = input.prompt.trim()
    if (!name) fail('An expert needs a name.')
    if (name.length > 40) fail('An expert name can be at most 40 characters.')
    if (!prompt) fail('An expert needs a prompt: what it looks for and how it works.')
    if (!Number.isInteger(input.color) || input.color < 2 || input.color > 8) fail('Pick one of the eight colours for the expert.')
    const initials = (input.initials?.trim() || name.split(/\s+/).map((w) => w[0]).join('').slice(0, 2)).toUpperCase().slice(0, 3)
    if (input.id && PRESET_HATS.some((h) => h.id === input.id)) fail('A preset expert cannot be changed. Make a new one instead.')
    const row = {
      name,
      initials,
      color: input.color,
      short: input.short.trim().slice(0, 80),
      prompt,
      avatar: input.avatar ? JSON.stringify(input.avatar) : null,
      model: input.model || null
    }
    if (input.id && this.get(input.id)) {
      this.orm.update(hats).set(row).where(eq(hats.id, input.id)).run()
      return this.get(input.id)!
    }
    const id = `custom-${randomUUID().slice(0, 8)}`
    this.orm.insert(hats).values({ id, ...row, createdAt: Date.now() }).run()
    return this.get(id)!
  }

  remove(id: string) {
    if (PRESET_HATS.some((h) => h.id === id)) fail('A preset expert cannot be removed.')
    this.orm.delete(hats).where(eq(hats.id, id)).run()
  }
}

function toHat(row: typeof hats.$inferSelect): Hat {
  return {
    id: row.id,
    name: row.name,
    initials: row.initials,
    color: row.color,
    short: row.short,
    prompt: row.prompt,
    model: row.model,
    avatar: row.avatar ? (JSON.parse(row.avatar) as { headwear: string; outfit: string }) : undefined
  }
}

/** Finds an expert by id: a preset first, then the user's own. */
export function hatLookup(store: HatStore): (id: string) => Hat | undefined {
  return (id) => PRESET_HATS.find((h) => h.id === id) ?? store.get(id)
}

/** The saved teams of experts. */
export class TeamStore {
  private orm: ReturnType<typeof orm>

  constructor(db: DatabaseSync) {
    this.orm = orm(db)
  }

  list(): HuddleTeam[] {
    return this.orm.select().from(huddleTeams).orderBy(asc(huddleTeams.createdAt)).all().map(toTeam)
  }

  /** Saves a team by its id, or makes a new one. At least one expert is needed. */
  save(input: { id?: string; name: string; hatIds: string[] }): HuddleTeam {
    const name = input.name.trim()
    if (!name) fail('A team needs a name.')
    if (!input.hatIds.length) fail('A team needs at least one expert.')
    const hatIds = JSON.stringify([...new Set(input.hatIds)])
    if (input.id) {
      const found = this.orm.select().from(huddleTeams).where(and(eq(huddleTeams.id, input.id))).get()
      if (found) {
        this.orm.update(huddleTeams).set({ name, hatIds }).where(eq(huddleTeams.id, input.id)).run()
        return toTeam({ ...found, name, hatIds })
      }
    }
    const id = `team-${randomUUID().slice(0, 8)}`
    this.orm.insert(huddleTeams).values({ id, name, hatIds, createdAt: Date.now() }).run()
    return toTeam({ id, name, hatIds, createdAt: Date.now() })
  }

  remove(id: string) {
    this.orm.delete(huddleTeams).where(eq(huddleTeams.id, id)).run()
  }
}

function toTeam(row: { id: string; name: string; hatIds: string; createdAt: number }): HuddleTeam {
  return { id: row.id, name: row.name, hatIds: JSON.parse(row.hatIds) as string[] }
}
