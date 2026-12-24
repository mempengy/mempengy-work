import { and, eq, lte } from 'drizzle-orm';
import type { DatabaseSync } from 'node:sqlite';
import { artifactClaims } from './schema';
import { orm } from './migrations';
import { changesPart, isLockChanged, labelOf, partOfBlock } from './agent/tools/claim-rules';
import { BlockStore } from './artifact-blocks';
import { ClaimLine, type Wait } from './claim-line';
import type { Identified } from '../shared/block-ids';
import type { ArtifactLocks } from './artifact-rows';
import type { Actor } from '../shared/actor';

export interface ClaimRow {
  artifactId: number;
  part: string;
  blockId: number;
  actor: Actor;
  expiresAt: number;
}

/** How long a claim on a part of an artifact holds unless it is renewed. */
export const CLAIM_TTL_MS = 600_000;

/** How long a part is held for the one that reached the head of the line, until it works on it. */
export const RESERVE_TTL_MS = 120_000;

/** The clock of the claims. Tests pass their own. */
export type Clock = () => number;

/**
 * Claims say "I am working on this part of that artifact". The agent tools refuse a change to a part another agent holds (the user's
 * own edits are never refused). A claim expires unless it is renewed, or its holder waits for an answer. Claiming a part another
 * member holds is refused, with the name and the time it is held until.
 */
export class ClaimStore {
  private orm: ReturnType<typeof orm>;
  readonly blocks: BlockStore;
  readonly line: ClaimLine;
  /** Those the user took a lock from, to be told on their next write. */
  private readonly taken = new Set<string>();

  constructor(
    db: DatabaseSync,
    readonly nameOf: (actor: Actor) => string,
    private now: Clock = Date.now,
    /** Whether the actor waits for an answer: what it holds then does not expire. */
    private readonly isWaiting: (actor: Actor) => boolean = () => false
  ) {
    this.orm = orm(db);
    this.blocks = new BlockStore(db);
    this.line = new ClaimLine(db, this.blocks, {
      list: (artifactId) => this.list(artifactId),
      reserve: ({ artifactId, part, blockId, actor }) => this.claim(artifactId, { part, blockId }, actor, RESERVE_TTL_MS)
    });
  }

  private isLive({ actor, expiresAt }: { actor: string; expiresAt: number }): boolean {
    return expiresAt > this.now() || this.isWaiting(actor as Actor);
  }

  /** "until 14:05", or why a claim past that time still holds. */
  describeEnd({ expiresAt }: { expiresAt: number }): string {
    return expiresAt > this.now() ? `until ${new Date(expiresAt).toTimeString().slice(0, 5)}` : 'until they have their answer';
  }

  /** Gives the actor's claims their full time again: on one artifact, or all of them. */
  renew(actor: Actor, artifactId?: number) {
    this.orm
      .update(artifactClaims)
      .set({ expiresAt: this.now() + CLAIM_TTL_MS })
      .where(and(eq(artifactClaims.actor, actor), artifactId === undefined ? undefined : eq(artifactClaims.artifactId, artifactId)))
      .run();
  }

  /** What an agent is told when a part it would change is another's. */
  private refusal(wait: Wait, held: ClaimRow, label: string): string {
    const advice =
      this.line.join(wait, held.actor) || 'Work on another part, leave a comment with the artifact_comment_add tool, or try again once it is released.';

    return `${label} of #${wait.artifactId} is being edited by ${this.nameOf(held.actor)} ${this.describeEnd(held)}, so nothing was changed. ${advice}`;
  }

  /** The user takes a lock away. Its holder is told when it next writes there; the line moves on. */
  take(artifactId: number, part: string, actor: Actor, blockId?: number) {
    this.taken.add(`${actor} ${artifactId} ${part}`);
    this.release(artifactId, part, actor, blockId);
  }

  private tellTaken(artifactId: number, actor: Actor) {
    const prefix = `${actor} ${artifactId} `;
    const notices = [...this.taken].filter((notice) => notice.startsWith(prefix));
    if (notices.length) {
      for (const notice of notices) {
        this.taken.delete(notice);
      }

      const parts = notices.map((notice) => notice.slice(prefix.length)).join(', ');
      throw new Error(`The user released your lock on ${parts} of #${artifactId}, so nothing was changed. Read it again before you write.`);
    }
  }

  /** Throws when another actor holds a part that `isTouched`. The caller's own claims get their full time again. */
  assertUntouched(artifactId: number, actor: Actor, isTouched: (claim: ClaimRow) => boolean, blocks: Identified[] = []) {
    this.tellTaken(artifactId, actor);
    this.renew(actor, artifactId);
    const held = this.list(artifactId).find((claim) => claim.actor !== actor && isTouched(claim));
    if (held) {
      throw new Error(this.refusal({ artifactId, part: held.part, blockId: held.blockId, actor }, held, labelOf(held, blocks)));
    }
  }

  /** Throws when a rewrite of an artifact's text would change what another actor holds. A rename also takes the whole page. */
  assertFree({ artifactId, actor, before, after, isRename }: Parameters<ArtifactLocks['assertFree']>[0]) {
    const isOnBlock = this.list(artifactId).some((claim) => claim.actor !== actor && claim.blockId >= 0);
    const old = isOnBlock ? this.blocks.sync(artifactId, before) : [];
    const now = isOnBlock ? this.blocks.preview(artifactId, after) : [];
    const isTouched = (claim: ClaimRow) =>
      (isRename && claim.part === 'page') || (claim.blockId >= 0 ? isLockChanged(claim.blockId, old, now) : changesPart(claim.part, before, after));
    this.assertUntouched(artifactId, actor, isTouched, old);
  }

  /**
   * Keeps a document's block IDs in step with its text, and its locks with their blocks: one whose block is gone goes too.
   * Whether what any claim is called changed.
   */
  follow(artifactId: number, before: string, after: string): boolean {
    this.blocks.sync(artifactId, before);
    const blocks = this.blocks.sync(artifactId, after);
    let isChanged = false;
    for (const row of this.orm.select().from(artifactClaims).where(eq(artifactClaims.artifactId, artifactId)).all()) {
      if (row.blockId < 0) {
        continue;
      }

      const block = blocks.find((candidate) => candidate.id === row.blockId);
      const part = block && partOfBlock(block.text);
      if (part === row.part) {
        continue;
      }

      const where = eq(artifactClaims.id, row.id);
      if (part) {
        this.orm.update(artifactClaims).set({ part }).where(where).run();
      } else {
        this.orm.delete(artifactClaims).where(where).run();
      }

      isChanged = true;
    }

    if (isChanged) {
      this.line.serve();
    }

    return isChanged;
  }

  /** Which section of those so headed a claim is on, counting from 0; undefined for a claim on no section. */
  sectionNumber(claim: ClaimRow, markdown: string): number | undefined {
    if (claim.blockId < 0 || !claim.part.startsWith('heading:')) {
      return undefined;
    }

    const same = this.blocks.preview(claim.artifactId, markdown).filter((block) => partOfBlock(block.text) === claim.part);

    return same.findIndex((block) => block.id === claim.blockId);
  }

  /** Takes the part for this actor, or renews it. Expired claims on the artifact are dropped first. */
  claim(artifactId: number, wanted: string | { part: string; blockId: number }, actor: Actor, ttlMs: number): ClaimRow {
    const { part, blockId } = typeof wanted === 'string' ? { part: wanted, blockId: -1 } : wanted;
    const now = this.now();
    const stale = this.orm
      .select()
      .from(artifactClaims)
      .where(and(eq(artifactClaims.artifactId, artifactId), lte(artifactClaims.expiresAt, now)))
      .all()
      .filter((claim) => !this.isLive(claim));
    for (const claim of stale) {
      this.orm.delete(artifactClaims).where(eq(artifactClaims.id, claim.id)).run();
    }

    const held = this.orm
      .select()
      .from(artifactClaims)
      .where(and(eq(artifactClaims.artifactId, artifactId), eq(artifactClaims.part, part), eq(artifactClaims.blockId, blockId)))
      .get();
    if (held && held.actor !== actor) {
      throw new Error(
        `${part} of #${artifactId} is being edited by ${this.nameOf(held.actor as Actor)} ${this.describeEnd(held)}. ${this.line.join({ artifactId, part, blockId, actor }, held.actor as Actor) || 'Work on another part, or ask them with huddle_ask.'}`
      );
    }

    const expiresAt = now + ttlMs;
    if (held) {
      this.orm.update(artifactClaims).set({ expiresAt }).where(eq(artifactClaims.id, held.id)).run();
    } else {
      this.orm.insert(artifactClaims).values({ artifactId, part, blockId, actor, expiresAt }).run();
    }

    this.line.leave(artifactId, actor, part);
    this.taken.delete(`${actor} ${artifactId} ${part}`);

    return { artifactId, part, blockId, actor, expiresAt };
  }

  /** Gives the part up: one block of that name when `blockId` is given. Other claims are left as they are. */
  release(artifactId: number, part: string, actor: Actor, blockId?: number) {
    this.orm
      .delete(artifactClaims)
      .where(
        and(
          eq(artifactClaims.artifactId, artifactId),
          eq(artifactClaims.part, part),
          eq(artifactClaims.actor, actor),
          blockId === undefined ? undefined : eq(artifactClaims.blockId, blockId)
        )
      )
      .run();
    this.line.serve();
  }

  /** Gives up every claim the actor holds, when its run ends or its huddle does. */
  releaseAll(actor: Actor) {
    this.orm.delete(artifactClaims).where(eq(artifactClaims.actor, actor)).run();
    this.line.serve();
  }

  /** Gives up what the actor holds on these artifacts. */
  releaseIn(artifactIds: number[], actor: Actor) {
    for (const artifactId of artifactIds) {
      this.orm
        .delete(artifactClaims)
        .where(and(eq(artifactClaims.artifactId, artifactId), eq(artifactClaims.actor, actor)))
        .run();
    }

    this.line.serve();
  }

  /** The claims on an artifact that have not expired. */
  list(artifactId: number): ClaimRow[] {
    return this.orm
      .select()
      .from(artifactClaims)
      .where(eq(artifactClaims.artifactId, artifactId))
      .all()
      .filter((claim) => this.isLive(claim))
      .map((claim) => ({ artifactId: claim.artifactId, part: claim.part, blockId: claim.blockId, actor: claim.actor as Actor, expiresAt: claim.expiresAt }));
  }

  /** Whether the actor holds the part right now. */
  holds(artifactId: number, part: string, actor: Actor): boolean {
    return this.list(artifactId).some((claim) => claim.part === part && claim.actor === actor);
  }
}

/** The claims as the artifact store enforces them: every agent write is checked, and every write moves them with the text. */
export const locksOf = (claims: ClaimStore, moved: (threadId: string) => void): ArtifactLocks => ({
  assertFree: (change) => claims.assertFree(change),
  follow: (threadId, artifactId, before, after) => {
    if (claims.follow(artifactId, before, after)) {
      moved(threadId);
    }
  }
});
