import { and, eq, lte } from 'drizzle-orm';
import type { DatabaseSync } from 'node:sqlite';
import { artifactClaims } from './schema';
import { orm } from './migrations';
import type { Actor } from '../shared/actor';

export interface ClaimRow {
  artifactId: number;
  part: string;
  actor: Actor;
  expiresAt: number;
}

/** How long a claim on a part of an artifact holds unless it is renewed. */
export const CLAIM_TTL_MS = 600_000;

/** The clock of the claims. Tests pass their own. */
export type Clock = () => number;

/**
 * Claims say "I am working on this part of that artifact". They are advice: a write is still merged as before, and a claim expires
 * unless it is renewed. Claiming a part another member holds is refused, with the name and the time it is held until.
 */
export class ClaimStore {
  private orm: ReturnType<typeof orm>;

  constructor(
    db: DatabaseSync,
    readonly nameOf: (actor: Actor) => string,
    private now: Clock = Date.now
  ) {
    this.orm = orm(db);
  }

  /** Takes the part for this actor, or renews it. Expired claims on the artifact are dropped first. */
  claim(artifactId: number, part: string, actor: Actor, ttlMs: number): ClaimRow {
    const now = this.now();
    this.orm
      .delete(artifactClaims)
      .where(and(eq(artifactClaims.artifactId, artifactId), lte(artifactClaims.expiresAt, now)))
      .run();
    const held = this.orm
      .select()
      .from(artifactClaims)
      .where(and(eq(artifactClaims.artifactId, artifactId), eq(artifactClaims.part, part)))
      .get();
    if (held && held.actor !== actor) {
      const until = new Date(held.expiresAt).toTimeString().slice(0, 5);
      throw new Error(
        `${part} of #${artifactId} is being edited by ${this.nameOf(held.actor as Actor)} until ${until}. Work on another part, or ask them with huddle_ask.`
      );
    }

    const expiresAt = now + ttlMs;
    if (held) {
      this.orm.update(artifactClaims).set({ expiresAt }).where(eq(artifactClaims.id, held.id)).run();
    } else {
      this.orm.insert(artifactClaims).values({ artifactId, part, actor, expiresAt }).run();
    }

    return { artifactId, part, actor, expiresAt };
  }

  /** Gives the part up. Other claims are left as they are. */
  release(artifactId: number, part: string, actor: Actor) {
    this.orm
      .delete(artifactClaims)
      .where(and(eq(artifactClaims.artifactId, artifactId), eq(artifactClaims.part, part), eq(artifactClaims.actor, actor)))
      .run();
  }

  /** Gives up every claim the actor holds, when its run ends or its huddle does. */
  releaseAll(actor: Actor) {
    this.orm.delete(artifactClaims).where(eq(artifactClaims.actor, actor)).run();
  }

  /** The claims on an artifact that have not expired. */
  list(artifactId: number): ClaimRow[] {
    const now = this.now();

    return this.orm
      .select()
      .from(artifactClaims)
      .where(eq(artifactClaims.artifactId, artifactId))
      .all()
      .filter((claim) => claim.expiresAt > now)
      .map((claim) => ({ artifactId: claim.artifactId, part: claim.part, actor: claim.actor as Actor, expiresAt: claim.expiresAt }));
  }

  /** Whether the actor holds the part right now. */
  holds(artifactId: number, part: string, actor: Actor): boolean {
    return this.list(artifactId).some((claim) => claim.part === part && claim.actor === actor);
  }
}
