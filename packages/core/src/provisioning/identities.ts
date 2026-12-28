import type { PersonIdentity } from './locations';

/** Where what the sign-in said about each person is kept between servers. */
export interface IdentityPersistence {
  load(ownerId: string): Promise<PersonIdentity | undefined>;
  save(ownerId: string, identity: PersonIdentity): Promise<void>;
}

const sortedEntries = (attributes: PersonIdentity['attributes']) => Object.entries(attributes).sort(([first], [second]) => first.localeCompare(second));
const isSame = (before: PersonIdentity, after: PersonIdentity) =>
  JSON.stringify([before.groups, sortedEntries(before.attributes)]) === JSON.stringify([after.groups, sortedEntries(after.attributes)]);

/**
 * What the sign-in last said about each person: their groups and the named values (such as `uid`) the administrator maps from it.
 * Told on every request that carries a session, written through only when it changed, so a computer is started with what the sign-in
 * vouched for last, whichever server starts it. Nothing here comes from a client or from the model.
 */
export class PersonIdentities {
  private readonly known = new Map<string, PersonIdentity>();

  constructor(private readonly persistence?: IdentityPersistence) {}

  /** Records what the sign-in says now. Returns at once; the write happens only if it differs. */
  note(ownerId: string, identity: PersonIdentity): void {
    const before = this.known.get(ownerId);
    if (before && isSame(before, identity)) {
      return;
    }

    this.known.set(ownerId, { groups: [...identity.groups], attributes: { ...identity.attributes } });
    void this.persistence
      ?.save(ownerId, identity)
      .catch((failure) => console.warn(`[provisioning] Could not keep the identity of a person: ${(failure as Error).message}`));
  }

  /** What this server already knows, without asking the database. */
  peek(ownerId: string): PersonIdentity | undefined {
    return this.known.get(ownerId);
  }

  /** What is known: the shared copy, or what this server heard. Undefined for someone who never signed in through a Hub. */
  async get(ownerId: string): Promise<PersonIdentity | undefined> {
    // The shared copy is the one every server writes, so it is asked first; this server's own is for when there is none.
    const stored = await this.persistence?.load(ownerId);
    if (stored) {
      this.known.set(ownerId, stored);
    }

    return stored ?? this.known.get(ownerId);
  }
}
