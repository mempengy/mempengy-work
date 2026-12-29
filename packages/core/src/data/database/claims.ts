// Claims and the lines for them in the database. Each operation is one transaction, so two askers cannot both be given a part.
import type { Actor } from '@mempengy/shared/actor';
import { NO_BLOCK } from '@mempengy/shared/block-ids';
import { doPartsOverlap, partOfBlock } from '../../agent/tools/claim-rules';
import type { AppDb } from '../../domains';
import { DocBlockStore, type DbTransaction } from '../../doc-blocks';
import { CLAIM_TTL_MS, RESERVE_TTL_MS } from '../claim-terms';
import type { ClaimData, ClaimOutcome, ClaimRequest, ClaimRow, Grant, ReleaseRequest, Wait } from '../types';

/** The database, or a transaction on it. */
type Executor = AppDb | DbTransaction;

const toClaimRow = (row: { artifact_id: number; part: string; block_id: string; actor: string; expires_at: number }): ClaimRow => ({
  artifactId: row.artifact_id,
  part: row.part,
  blockId: row.block_id,
  actor: row.actor as Actor,
  expiresAt: row.expires_at
});

export class DatabaseClaims implements ClaimData {
  private readonly blocks: DocBlockStore;

  constructor(
    private readonly db: AppDb,
    private readonly now: () => number = Date.now
  ) {
    this.blocks = new DocBlockStore(db);
  }

  private transact<Result>(work: (tx: DbTransaction) => Promise<Result>): Promise<Result> {
    return this.db.transaction().execute(work);
  }

  private isLive(claim: ClaimRow, keptActors: Actor[]): boolean {
    return claim.expiresAt > this.now() || keptActors.includes(claim.actor);
  }

  private async rowsOf(executor: Executor, artifactId: number): Promise<ClaimRow[]> {
    const rows = await executor.selectFrom('artifact_claims').selectAll().where('artifact_id', '=', artifactId).execute();

    return rows.map(toClaimRow);
  }

  private async liveOn(executor: Executor, artifactId: number, keptActors: Actor[]): Promise<ClaimRow[]> {
    const rows = await this.rowsOf(executor, artifactId);

    return rows.filter((claim) => this.isLive(claim, keptActors));
  }

  list(artifactId: number): Promise<ClaimRow[]> {
    return this.rowsOf(this.db, artifactId);
  }

  async lapsingHolders(withinMs: number): Promise<Actor[]> {
    const rows = await this.db
      .selectFrom('artifact_claims')
      .select('actor')
      .distinct()
      .where('expires_at', '<=', this.now() + withinMs)
      .execute();

    return rows.map((row) => row.actor as Actor);
  }

  renew(actor: Actor, artifactId?: number): Promise<ClaimRow[]> {
    return this.transact(async (tx) => {
      let query = tx
        .updateTable('artifact_claims')
        .set({ expires_at: this.now() + CLAIM_TTL_MS })
        .where('actor', '=', actor);
      if (artifactId !== undefined) {
        query = query.where('artifact_id', '=', artifactId);
      }

      await query.execute();

      return artifactId === undefined ? [] : this.rowsOf(tx, artifactId);
    });
  }

  /**
   * A claim hangs on an artifact and has no owner of its own, so the artifact is looked up first: that read is narrowed to the caller,
   * and nobody can hang a row on another user's artifact by naming its number.
   */
  private async assertOwnArtifact(tx: DbTransaction, artifactId: number): Promise<void> {
    const artifact = await tx.selectFrom('artifacts').select('id').where('id', '=', artifactId).executeTakeFirst();
    if (!artifact) {
      throw new Error(`There is no artifact #${artifactId}.`);
    }
  }

  private async claimIn(tx: DbTransaction, { artifactId, part, blockId, actor, ttlMs }: ClaimRequest, keptActors: Actor[]): Promise<ClaimOutcome> {
    await this.assertOwnArtifact(tx, artifactId);
    const now = this.now();
    const past = await tx.selectFrom('artifact_claims').select(['id', 'actor']).where('artifact_id', '=', artifactId).where('expires_at', '<=', now).execute();
    for (const claim of past.filter((candidate) => !keptActors.includes(candidate.actor as Actor))) {
      await tx.deleteFrom('artifact_claims').where('id', '=', claim.id).execute();
    }

    const held = await tx
      .selectFrom('artifact_claims')
      .selectAll()
      .where('artifact_id', '=', artifactId)
      .where('part', '=', part)
      .where('block_id', '=', blockId)
      .executeTakeFirst();
    if (held && held.actor !== actor) {
      return { isTaken: false, heldBy: toClaimRow(held) };
    }

    const expiresAt = now + ttlMs;
    if (held) {
      await tx.updateTable('artifact_claims').set({ expires_at: expiresAt }).where('id', '=', held.id).execute();
    } else {
      await tx.insertInto('artifact_claims').values({ artifact_id: artifactId, part, block_id: blockId, actor, expires_at: expiresAt }).execute();
    }

    await this.leaveIn(tx, actor, artifactId, part);

    return { isTaken: true, claim: { artifactId, part, blockId, actor, expiresAt } };
  }

  claim(request: ClaimRequest, keptActors: Actor[]): Promise<ClaimOutcome> {
    return this.transact((tx) => this.claimIn(tx, request, keptActors));
  }

  private async waits(executor: Executor): Promise<Wait[]> {
    const rows = await executor.selectFrom('artifact_claim_waits').select(['artifact_id', 'part', 'block_id', 'actor']).orderBy('id', 'asc').execute();

    return rows.map((row) => ({ artifactId: row.artifact_id, part: row.part, blockId: row.block_id, actor: row.actor as Actor }));
  }

  /** Who holds something of what this wait is for. */
  private async holdersOf(executor: Executor, wait: Wait, keptActors: Actor[]): Promise<Actor[]> {
    const blocks = await this.blocks.list(wait.artifactId, executor);
    const claims = await this.liveOn(executor, wait.artifactId, keptActors);

    return claims.filter((claim) => claim.actor !== wait.actor && doPartsOverlap(wait, claim, blocks)).map((claim) => claim.actor);
  }

  private async aheadOf(executor: Executor, actor: Actor, keptActors: Actor[]): Promise<Actor[]> {
    const holders: Actor[] = [];
    const waits = await this.waits(executor);
    for (const wait of waits.filter((candidate) => candidate.actor === actor)) {
      holders.push(...(await this.holdersOf(executor, wait, keptActors)));
    }

    return holders;
  }

  /** Gives each part that has become free to the first in line for it. */
  private async serve(tx: DbTransaction, keptActors: Actor[]): Promise<Grant[]> {
    const grants: Grant[] = [];
    for (const wait of await this.waits(tx)) {
      const blocks = await this.blocks.list(wait.artifactId, tx);
      const isGone = wait.blockId !== NO_BLOCK && !blocks.some((block) => block.id === wait.blockId);
      const holders = isGone ? [] : await this.holdersOf(tx, wait, keptActors);
      if (holders.length) {
        continue;
      }

      await this.leaveIn(tx, wait.actor, wait.artifactId, wait.part);
      if (!isGone) {
        const { artifactId, part, blockId, actor } = wait;
        const outcome = await this.claimIn(tx, { artifactId, part, blockId, actor, ttlMs: RESERVE_TTL_MS }, keptActors);
        // An expired claim of one who is waited for can still be in the way; its holder keeps it.
        if (!outcome.isTaken) {
          continue;
        }
      }

      grants.push({ wait, isGone });
    }

    return grants;
  }

  release({ artifactId, part, actor, blockId }: ReleaseRequest, keptActors: Actor[]): Promise<Grant[]> {
    return this.transact(async (tx) => {
      let query = tx.deleteFrom('artifact_claims').where('artifact_id', '=', artifactId).where('part', '=', part).where('actor', '=', actor);
      if (blockId !== undefined) {
        query = query.where('block_id', '=', blockId);
      }

      await query.execute();

      return this.serve(tx, keptActors);
    });
  }

  releaseAll(actor: Actor, keptActors: Actor[]): Promise<Grant[]> {
    return this.transact(async (tx) => {
      await tx.deleteFrom('artifact_claims').where('actor', '=', actor).execute();

      return this.serve(tx, keptActors);
    });
  }

  releaseIn(artifactIds: number[], actor: Actor, keptActors: Actor[]): Promise<Grant[]> {
    return this.transact(async (tx) => {
      for (const artifactId of artifactIds) {
        await tx.deleteFrom('artifact_claims').where('artifact_id', '=', artifactId).where('actor', '=', actor).execute();
      }

      return this.serve(tx, keptActors);
    });
  }

  follow(artifactId: number, keptActors: Actor[]): Promise<{ isChanged: boolean; grants: Grant[] }> {
    return this.transact(async (tx) => {
      const blocks = await this.blocks.list(artifactId, tx);
      const rows = await tx.selectFrom('artifact_claims').selectAll().where('artifact_id', '=', artifactId).execute();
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
          await tx.updateTable('artifact_claims').set({ part }).where('id', '=', row.id).execute();
        } else {
          await tx.deleteFrom('artifact_claims').where('id', '=', row.id).execute();
        }

        isChanged = true;
      }

      return { isChanged, grants: isChanged ? await this.serve(tx, keptActors) : [] };
    });
  }

  /** Whether `from` waits, directly or through others, for `target`. */
  private async waitsFor(tx: DbTransaction, search: { from: Actor; target: Actor; seen: Set<Actor> }, keptActors: Actor[]): Promise<boolean> {
    const { from, target, seen } = search;
    seen.add(from);
    for (const holder of await this.aheadOf(tx, from, keptActors)) {
      if (holder === target || (!seen.has(holder) && (await this.waitsFor(tx, { from: holder, target, seen }, keptActors)))) {
        return true;
      }
    }

    return false;
  }

  joinLine(wait: Wait, holder: Actor, keptActors: Actor[]): Promise<'joined' | 'wouldDeadlock'> {
    return this.transact(async (tx) => {
      await this.assertOwnArtifact(tx, wait.artifactId);
      if (await this.waitsFor(tx, { from: holder, target: wait.actor, seen: new Set() }, keptActors)) {
        return 'wouldDeadlock';
      }

      await tx
        .insertInto('artifact_claim_waits')
        .values({ artifact_id: wait.artifactId, part: wait.part, block_id: wait.blockId, actor: wait.actor })
        .onConflict((oc) => oc.doNothing())
        .execute();

      return 'joined';
    });
  }

  private async leaveIn(executor: Executor, actor: Actor, artifactId?: number | null, part?: string): Promise<boolean> {
    let select = executor.selectFrom('artifact_claim_waits').select('id').where('actor', '=', actor);
    let remove = executor.deleteFrom('artifact_claim_waits').where('actor', '=', actor);
    if (artifactId !== undefined && artifactId !== null) {
      select = select.where('artifact_id', '=', artifactId);
      remove = remove.where('artifact_id', '=', artifactId);
    }

    if (part !== undefined) {
      select = select.where('part', '=', part);
      remove = remove.where('part', '=', part);
    }

    const places = await select.execute();
    const wasInLine = places.length > 0;
    await remove.execute();

    return wasInLine;
  }

  leaveLine(actor: Actor, artifactId?: number | null, part?: string): Promise<boolean> {
    return this.transact((tx) => this.leaveIn(tx, actor, artifactId, part));
  }

  async waitsOf(actor: Actor): Promise<Wait[]> {
    const waits = await this.waits(this.db);

    return waits.filter((wait) => wait.actor === actor);
  }

  holdersAhead(actor: Actor, keptActors: Actor[]): Promise<Actor[]> {
    return this.aheadOf(this.db, actor, keptActors);
  }
}
