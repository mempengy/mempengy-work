import { and, asc, eq } from 'drizzle-orm';
import type { DatabaseSync } from 'node:sqlite';
import { artifactClaimWaits } from './schema';
import { orm } from './migrations';
import { doPartsOverlap, type Part } from './agent/tools/claim-rules';
import type { DocBlockStore } from './doc-blocks';
import { NO_BLOCK } from '../shared/block-ids';
import type { Actor } from '../shared/actor';

export type Wait = Part & { artifactId: number; actor: Actor };

/** What the huddle does for those in line. Without it nobody is put in one. */
export interface LineKeeper {
  /** Whether this actor can be woken later. */
  canWait: (actor: Actor) => boolean;
  /** It reached the head of the line: it holds the part now, or `isGone` and there is no such part any more. */
  granted: (wait: Wait, isGone: boolean) => void;
}

/** Who holds what, as the line asks. */
export interface Holdings {
  list: (artifactId: number) => (Part & { actor: Actor })[];
  reserve: (wait: Wait) => void;
}

/** Those waiting for a part, first come first served. */
/** What an agent is told to do when a part is taken, in the words of the tools it has. */
export interface ClaimAdvice {
  /** After it was put in line for the part. */
  inLine: string;
  /** When a part is held by someone else and there is no line to join. */
  busy: string;
}

export const DEFAULT_CLAIM_ADVICE: ClaimAdvice = {
  inLine: 'work on another part, or end your turn. Do not try again before that.',
  busy: 'Work on another part, or ask them.'
};

export class ClaimLine {
  private orm: ReturnType<typeof orm>;
  keeper?: LineKeeper;

  constructor(
    db: DatabaseSync,
    private readonly blocks: DocBlockStore,
    private readonly holdings: Holdings,
    private readonly advice: () => ClaimAdvice
  ) {
    this.orm = orm(db);
  }

  private all(): Wait[] {
    return this.orm
      .select()
      .from(artifactClaimWaits)
      .orderBy(asc(artifactClaimWaits.id))
      .all()
      .map(({ artifactId, part, blockId, actor }) => ({ artifactId, part, blockId, actor: actor as Actor }));
  }

  /** Who holds something of what this wait is for. */
  private holdersOf(wait: Wait): Actor[] {
    const blocks = this.blocks.list(wait.artifactId);

    return this.holdings
      .list(wait.artifactId)
      .filter((claim) => claim.actor !== wait.actor && doPartsOverlap(wait, claim, blocks))
      .map((claim) => claim.actor);
  }

  /** Those this actor waits for. */
  holdersAhead(actor: Actor): Actor[] {
    return this.all()
      .filter((wait) => wait.actor === actor)
      .flatMap((wait) => this.holdersOf(wait));
  }

  waitsOf(actor: Actor): Wait[] {
    return this.all().filter((wait) => wait.actor === actor);
  }

  /** Whether `from` waits, directly or through others, for `target`. */
  private waitsFor(from: Actor, target: Actor, seen = new Set<Actor>()): boolean {
    seen.add(from);

    return this.holdersAhead(from).some((holder) => holder === target || (!seen.has(holder) && this.waitsFor(holder, target, seen)));
  }

  /** Puts the actor in line, and says what it was told about that; empty when it cannot wait. */
  join(wait: Wait, holder: Actor): string {
    if (!this.keeper?.canWait(wait.actor)) {
      return '';
    }

    if (this.waitsFor(holder, wait.actor)) {
      return 'You hold something they are waiting for, so you are not put in line: finish your own part and release it with artifact_release first.';
    }

    this.orm.insert(artifactClaimWaits).values(wait).onConflictDoNothing().run();

    return `You are in line for it and will get a message when it is yours: ${this.advice().inLine}`;
  }

  /** Takes the actor out of line: for one part, or for everything. Whether it was in line. */
  leave(artifactId: number | null, actor: Actor, part?: string): boolean {
    const where = and(
      eq(artifactClaimWaits.actor, actor),
      artifactId === null ? undefined : eq(artifactClaimWaits.artifactId, artifactId),
      part === undefined ? undefined : eq(artifactClaimWaits.part, part)
    );
    const wasInLine = this.orm.select().from(artifactClaimWaits).where(where).all().length > 0;
    this.orm.delete(artifactClaimWaits).where(where).run();

    return wasInLine;
  }

  /** Gives each part that has become free to the first in line for it. */
  serve() {
    for (const wait of this.all()) {
      const isGone = wait.blockId !== NO_BLOCK && !this.blocks.list(wait.artifactId).some((block) => block.id === wait.blockId);
      if (!isGone && this.holdersOf(wait).length) {
        continue;
      }

      this.leave(wait.artifactId, wait.actor, wait.part);
      if (!isGone) {
        this.holdings.reserve(wait);
      }

      this.keeper?.granted(wait, isGone);
    }
  }
}
