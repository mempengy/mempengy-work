import type { AppDb } from './domains';
import { changesPart, isLockChanged, labelOf, partOfBlock } from './agent/tools/claim-rules';
import { DocBlockStore } from './doc-blocks';
import { ClaimLine, DEFAULT_CLAIM_ADVICE, type ClaimAdvice, type Wait } from './claim-line';
import { NO_BLOCK, type Identified } from '@mempengy/shared/block-ids';
import type { ArtifactLocks } from './artifact-rows';
import type { Actor } from '@mempengy/shared/actor';

export interface ClaimRow {
  artifactId: number;
  part: string;
  /** The document block the lock is on; `NO_BLOCK` for a part that is not one. */
  blockId: string;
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
  readonly blocks: DocBlockStore;
  readonly line: ClaimLine;
  /** Those the user took a lock from, to be told on their next write. */
  private readonly taken = new Set<string>();
  /** What an agent is told to do when a part is taken, in the words of the tools it has. */
  advice: ClaimAdvice = DEFAULT_CLAIM_ADVICE;

  constructor(
    private readonly db: AppDb,
    readonly nameOf: (actor: Actor) => string,
    private now: Clock = Date.now,
    /** Whether the actor waits for an answer: what it holds then does not expire. */
    private readonly isWaiting: (actor: Actor) => boolean = () => false
  ) {
    this.blocks = new DocBlockStore(db);
    this.line = new ClaimLine(
      db,
      this.blocks,
      {
        list: (artifactId) => this.list(artifactId),
        reserve: ({ artifactId, part, blockId, actor }) => this.claim(artifactId, { part, blockId }, actor, RESERVE_TTL_MS)
      },
      () => this.advice
    );
  }

  private isLive({ actor, expiresAt }: { actor: string; expiresAt: number }): boolean {
    return expiresAt > this.now() || this.isWaiting(actor as Actor);
  }

  /** "until 14:05", or why a claim past that time still holds. */
  describeEnd({ expiresAt }: { expiresAt: number }): string {
    return expiresAt > this.now() ? `until ${new Date(expiresAt).toTimeString().slice(0, 5)}` : 'until they have their answer';
  }

  /** Gives the actor's claims their full time again: on one artifact, or all of them. */
  async renew(actor: Actor, artifactId?: number): Promise<void> {
    let query = this.db
      .updateTable('artifact_claims')
      .set({ expires_at: this.now() + CLAIM_TTL_MS })
      .where('actor', '=', actor);
    if (artifactId !== undefined) {
      query = query.where('artifact_id', '=', artifactId);
    }

    await query.execute();
  }

  /** What an agent is told when a part it would change is another's. */
  private async refusal(wait: Wait, held: ClaimRow, label: string): Promise<string> {
    const advice =
      (await this.line.join(wait, held.actor)) || 'Work on another part, leave a comment with the artifact_comment_add tool, or try again once it is released.';

    return `${label} of #${wait.artifactId} is being edited by ${this.nameOf(held.actor)} ${this.describeEnd(held)}, so nothing was changed. ${advice}`;
  }

  /** The user takes a lock away. Its holder is told when it next writes there; the line moves on. */
  async take(artifactId: number, part: string, actor: Actor, blockId?: string): Promise<void> {
    this.taken.add(`${actor} ${artifactId} ${part}`);
    await this.release(artifactId, part, actor, blockId);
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
  async assertUntouched(artifactId: number, actor: Actor, isTouched: (claim: ClaimRow) => boolean, blocks: Identified[] = []): Promise<void> {
    this.tellTaken(artifactId, actor);
    await this.renew(actor, artifactId);
    const held = (await this.list(artifactId)).find((claim) => claim.actor !== actor && isTouched(claim));
    if (held) {
      throw new Error(await this.refusal({ artifactId, part: held.part, blockId: held.blockId, actor }, held, labelOf(held, blocks)));
    }
  }

  /** Throws when a rewrite of an artifact's text would change what another actor holds. A rename also takes the whole page. */
  async assertFree({ artifactId, actor, before, after, blocks, isRename }: Parameters<ArtifactLocks['assertFree']>[0]): Promise<void> {
    const isTouched = (claim: ClaimRow) =>
      (isRename && claim.part === 'page') ||
      (claim.blockId !== NO_BLOCK ? isLockChanged(claim.blockId, blocks.before, blocks.after) : changesPart(claim.part, before, after));
    await this.assertUntouched(artifactId, actor, isTouched, blocks.before);
  }

  /**
   * Keeps a document's locks with their blocks, which are stored already: a lock whose block is gone goes too, and one whose block
   * was renamed is called by the new name. Whether what any claim is called changed.
   */
  async follow(artifactId: number): Promise<boolean> {
    const blocks = await this.blocks.list(artifactId);
    const rows = await this.db.selectFrom('artifact_claims').selectAll().where('artifact_id', '=', artifactId).execute();
    let isChanged = false;
    for (const row of rows) {
      if (row.block_id === NO_BLOCK) {
        continue;
      }

      const block = blocks.find((candidate) => candidate.id === row.block_id);
      const part = block && partOfBlock(block.text);
      if (part === row.part) {
        continue;
      }

      if (part) {
        await this.db.updateTable('artifact_claims').set({ part }).where('id', '=', row.id).execute();
      } else {
        await this.db.deleteFrom('artifact_claims').where('id', '=', row.id).execute();
      }

      isChanged = true;
    }

    if (isChanged) {
      await this.line.serve();
    }

    return isChanged;
  }

  /** Takes the part for this actor, or renews it. Expired claims on the artifact are dropped first. */
  async claim(artifactId: number, wanted: string | { part: string; blockId: string }, actor: Actor, ttlMs: number): Promise<ClaimRow> {
    const { part, blockId } = typeof wanted === 'string' ? { part: wanted, blockId: NO_BLOCK } : wanted;
    const now = this.now();
    const stale = (
      await this.db
        .selectFrom('artifact_claims')
        .select(['id', 'actor', 'expires_at'])
        .where('artifact_id', '=', artifactId)
        .where('expires_at', '<=', now)
        .execute()
    ).filter((claim) => !this.isLive({ actor: claim.actor, expiresAt: claim.expires_at }));
    for (const claim of stale) {
      await this.db.deleteFrom('artifact_claims').where('id', '=', claim.id).execute();
    }

    const held = await this.db
      .selectFrom('artifact_claims')
      .selectAll()
      .where('artifact_id', '=', artifactId)
      .where('part', '=', part)
      .where('block_id', '=', blockId)
      .executeTakeFirst();
    if (held && held.actor !== actor) {
      throw new Error(
        `${part} of #${artifactId} is being edited by ${this.nameOf(held.actor as Actor)} ${this.describeEnd({ expiresAt: held.expires_at })}. ${(await this.line.join({ artifactId, part, blockId, actor }, held.actor as Actor)) || this.advice.busy}`
      );
    }

    const expiresAt = now + ttlMs;
    if (held) {
      await this.db.updateTable('artifact_claims').set({ expires_at: expiresAt }).where('id', '=', held.id).execute();
    } else {
      await this.db.insertInto('artifact_claims').values({ artifact_id: artifactId, part, block_id: blockId, actor, expires_at: expiresAt }).execute();
    }

    await this.line.leave(artifactId, actor, part);
    this.taken.delete(`${actor} ${artifactId} ${part}`);

    return { artifactId, part, blockId, actor, expiresAt };
  }

  /** Gives the part up: one block of that name when `blockId` is given. Other claims are left as they are. */
  async release(artifactId: number, part: string, actor: Actor, blockId?: string): Promise<void> {
    let query = this.db.deleteFrom('artifact_claims').where('artifact_id', '=', artifactId).where('part', '=', part).where('actor', '=', actor);
    if (blockId !== undefined) {
      query = query.where('block_id', '=', blockId);
    }

    await query.execute();
    await this.line.serve();
  }

  /** Gives up every claim the actor holds, when its run ends or its huddle does. */
  async releaseAll(actor: Actor): Promise<void> {
    await this.db.deleteFrom('artifact_claims').where('actor', '=', actor).execute();
    await this.line.serve();
  }

  /** Gives up what the actor holds on these artifacts. */
  async releaseIn(artifactIds: number[], actor: Actor): Promise<void> {
    for (const artifactId of artifactIds) {
      await this.db.deleteFrom('artifact_claims').where('artifact_id', '=', artifactId).where('actor', '=', actor).execute();
    }

    await this.line.serve();
  }

  /** The claims on an artifact that have not expired. */
  async list(artifactId: number): Promise<ClaimRow[]> {
    const rows = await this.db.selectFrom('artifact_claims').selectAll().where('artifact_id', '=', artifactId).execute();

    return rows
      .filter((claim) => this.isLive({ actor: claim.actor, expiresAt: claim.expires_at }))
      .map((claim) => ({
        artifactId: claim.artifact_id,
        part: claim.part,
        blockId: claim.block_id,
        actor: claim.actor as Actor,
        expiresAt: claim.expires_at
      }));
  }

  /** Whether the actor holds the part right now. */
  async holds(artifactId: number, part: string, actor: Actor): Promise<boolean> {
    return (await this.list(artifactId)).some((claim) => claim.part === part && claim.actor === actor);
  }
}

/** The claims as the artifact store enforces them: every agent write is checked, and every write moves them with the text. */
export const locksOf = (claims: ClaimStore, moved: (threadId: string) => void): ArtifactLocks => ({
  assertFree: (change) => claims.assertFree(change),
  follow: async (threadId, artifactId) => {
    if (await claims.follow(artifactId)) {
      moved(threadId);
    }
  }
});
