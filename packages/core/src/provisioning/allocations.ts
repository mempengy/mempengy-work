import type { AppDb } from '../domains';
import { runAsOwner } from '../ownership';

/** One slot per workspace. A pending creation expires, a connected generation keeps the slot until removal. */
export class Allocations {
  constructor(private readonly db: AppDb) {}

  reserve(owner: string, workspace: string, generation: string, expiresAt: number) {
    return runAsOwner(owner, () =>
      this.db.transaction().execute(async (tx) => {
        await tx.deleteFrom('compute_allocations').where('workspace_id', '=', workspace).where('expires_at', '<', Date.now()).execute();
        const result = await tx
          .insertInto('compute_allocations')
          .values({ owner_id: owner, workspace_id: workspace, generation, expires_at: expiresAt })
          .onConflict((conflict) => conflict.columns(['owner_id', 'workspace_id']).doNothing())
          .executeTakeFirst();

        return Number(result.numInsertedOrUpdatedRows) > 0;
      })
    );
  }

  async confirm(owner: string, generation: string) {
    const result = await runAsOwner(owner, () =>
      this.db.updateTable('compute_allocations').set({ expires_at: Number.MAX_SAFE_INTEGER }).where('generation', '=', generation).executeTakeFirst()
    );
    if (!Number(result.numUpdatedRows)) {
      throw new Error('The computer reservation expired.');
    }
  }

  release(owner: string, generation: string) {
    return runAsOwner(owner, () => this.db.deleteFrom('compute_allocations').where('generation', '=', generation).execute());
  }
}
