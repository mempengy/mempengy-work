// Skills and plugins as packed archives: a row says which blob is current, and an archive never changes.
import { createHash } from 'node:crypto';
import type { AppDb } from '../../domains';
import { runAsOwner } from '../../ownership';
import type { BlobStore } from '../../storage';
import { afterCommit } from '../../storage/transactions';
import type { ContainerArchive } from '../protocol';
import { checkArchive } from './archive-check';

export class UserArchives {
  constructor(
    private readonly db: AppDb,
    /** Counted against the user's limit. */
    private readonly blobs: BlobStore,
    private readonly onChanged: (ownerId: string) => void = () => undefined
  ) {}

  async list(): Promise<ContainerArchive[]> {
    const rows = await this.db.selectFrom('user_archives').select(['kind', 'name', 'hash', 'is_enabled']).orderBy('kind').orderBy('name').execute();

    return rows.map((row) => ({ kind: row.kind, name: row.name, hash: row.hash, isEnabled: Number(row.is_enabled) === 1 }));
  }

  /** The content of one of the user's archives, or nothing. */
  async read(ownerId: string, hash: string): Promise<Uint8Array | null> {
    return runAsOwner(ownerId, async () => {
      const row = await this.db.selectFrom('user_archives').select('blob_key').where('hash', '=', hash).executeTakeFirst();

      return row ? this.blobs.get(row.blob_key) : null;
    });
  }

  /** Keeps an archive in place of the one of that name. `isEnabled` counts only for a new one: after that the switch is the user's. */
  async put(ownerId: string, kind: ContainerArchive['kind'], name: string, bytes: Uint8Array): Promise<{ hash: string }> {
    const { isEnabled } = await checkArchive(kind, name, bytes);
    const hash = createHash('sha256').update(bytes).digest('hex');
    const earlier = await this.blobKeyOf(kind, name);
    const blobKey = await this.blobs.put(bytes, { ownerId, filename: `${name}.archive`, contentType: 'application/octet-stream' });
    const values = { hash, blob_key: blobKey, size: bytes.byteLength, updated_at: Date.now() };
    await this.db
      .insertInto('user_archives')
      .values({ owner_id: ownerId, kind, name, is_enabled: isEnabled ? 1 : 0, ...values })
      .onConflict((conflict) => conflict.columns(['owner_id', 'kind', 'name']).doUpdateSet(values))
      .execute();
    this.forget(earlier);
    this.announce(ownerId);

    return { hash };
  }

  async setEnabled(ownerId: string, kind: ContainerArchive['kind'], name: string, isEnabled: boolean): Promise<void> {
    await this.db
      .updateTable('user_archives')
      .set({ is_enabled: isEnabled ? 1 : 0, updated_at: Date.now() })
      .where('kind', '=', kind)
      .where('name', '=', name)
      .execute();
    this.announce(ownerId);
  }

  async remove(ownerId: string, kind: ContainerArchive['kind'], name: string): Promise<void> {
    const earlier = await this.blobKeyOf(kind, name);
    await this.db.deleteFrom('user_archives').where('kind', '=', kind).where('name', '=', name).execute();
    this.forget(earlier);
    this.announce(ownerId);
  }

  private async blobKeyOf(kind: ContainerArchive['kind'], name: string): Promise<string | undefined> {
    const row = await this.db.selectFrom('user_archives').select('blob_key').where('kind', '=', kind).where('name', '=', name).executeTakeFirst();

    return row?.blob_key;
  }

  /** A blob is deleted only once no row can come back to it. */
  private forget(blobKey: string | undefined): void {
    if (blobKey) {
      afterCommit(() => void this.blobs.delete(blobKey).catch((error: unknown) => console.warn('[containers] Could not delete an old archive:', error)));
    }
  }

  private announce(ownerId: string): void {
    afterCommit(() => this.onChanged(ownerId));
  }
}
