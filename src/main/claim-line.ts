import type { AppDb } from './persistence';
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
  list: (artifactId: number) => Promise<(Part & { actor: Actor })[]>;
  reserve: (wait: Wait) => Promise<unknown>;
}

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

/** Those waiting for a part, first come first served. */
export class ClaimLine {
  keeper?: LineKeeper;

  constructor(
    private readonly db: AppDb,
    private readonly blocks: DocBlockStore,
    private readonly holdings: Holdings,
    private readonly advice: () => ClaimAdvice
  ) {}

  private async all(): Promise<Wait[]> {
    const rows = await this.db
      .selectFrom('artifact_claim_waits')
      .select(['artifact_id', 'part', 'block_id', 'actor'])
      .orderBy('id', 'asc')
      .execute();

    return rows.map((row) => ({ artifactId: row.artifact_id, part: row.part, blockId: row.block_id, actor: row.actor as Actor }));
  }

  /** Who holds something of what this wait is for. */
  private async holdersOf(wait: Wait): Promise<Actor[]> {
    const [blocks, claims] = await Promise.all([this.blocks.list(wait.artifactId), this.holdings.list(wait.artifactId)]);

    return claims.filter((claim) => claim.actor !== wait.actor && doPartsOverlap(wait, claim, blocks)).map((claim) => claim.actor);
  }

  /** Those this actor waits for. */
  async holdersAhead(actor: Actor): Promise<Actor[]> {
    const waits = (await this.all()).filter((wait) => wait.actor === actor);
    const out: Actor[] = [];
    for (const wait of waits) {
      out.push(...(await this.holdersOf(wait)));
    }

    return out;
  }

  async waitsOf(actor: Actor): Promise<Wait[]> {
    return (await this.all()).filter((wait) => wait.actor === actor);
  }

  /** Whether `from` waits, directly or through others, for `target`. */
  private async waitsFor(from: Actor, target: Actor, seen = new Set<Actor>()): Promise<boolean> {
    seen.add(from);
    for (const holder of await this.holdersAhead(from)) {
      if (holder === target || (!seen.has(holder) && (await this.waitsFor(holder, target, seen)))) {
        return true;
      }
    }

    return false;
  }

  /** Puts the actor in line, and says what it was told about that; empty when it cannot wait. */
  async join(wait: Wait, holder: Actor): Promise<string> {
    if (!this.keeper?.canWait(wait.actor)) {
      return '';
    }

    if (await this.waitsFor(holder, wait.actor)) {
      return 'You hold something they are waiting for, so you are not put in line: finish your own part and release it with artifact_release first.';
    }

    await this.db
      .insertInto('artifact_claim_waits')
      .values({ artifact_id: wait.artifactId, part: wait.part, block_id: wait.blockId, actor: wait.actor })
      .onConflict((oc) => oc.doNothing())
      .execute();

    return `You are in line for it and will get a message when it is yours: ${this.advice().inLine}`;
  }

  /** Takes the actor out of line: for one part, or for everything. Whether it was in line. */
  async leave(artifactId: number | null, actor: Actor, part?: string): Promise<boolean> {
    let select = this.db.selectFrom('artifact_claim_waits').select('id').where('actor', '=', actor);
    let del = this.db.deleteFrom('artifact_claim_waits').where('actor', '=', actor);
    if (artifactId !== null) {
      select = select.where('artifact_id', '=', artifactId);
      del = del.where('artifact_id', '=', artifactId);
    }

    if (part !== undefined) {
      select = select.where('part', '=', part);
      del = del.where('part', '=', part);
    }

    const wasInLine = (await select.execute()).length > 0;
    await del.execute();

    return wasInLine;
  }

  /** Gives each part that has become free to the first in line for it. */
  async serve(): Promise<void> {
    for (const wait of await this.all()) {
      const blocks = await this.blocks.list(wait.artifactId);
      const isGone = wait.blockId !== NO_BLOCK && !blocks.some((block) => block.id === wait.blockId);
      if (!isGone && (await this.holdersOf(wait)).length) {
        continue;
      }

      await this.leave(wait.artifactId, wait.actor, wait.part);
      if (!isGone) {
        await this.holdings.reserve(wait);
      }

      this.keeper?.granted(wait, isGone);
    }
  }
}
