// What a container saved of its projects' unfinished git work. Parts are uploaded first; `commit` makes them the current ones in one
// step, so a container that dies while saving leaves the last good copy.
import type { AppDb } from '../../domains';
import { runAsOwner } from '../../ownership';
import type { BlobStore } from '../../storage';
import { afterCommit } from '../../storage/transactions';
import type { SavedWork } from '../protocol';
import { joined } from './database';

/** An uploaded part that no saved work names is dropped after this long. */
const UNUSED_PART_MS = 60 * 60_000;

export class SavedWorkStore {
  constructor(
    private readonly db: AppDb,
    /** Counted against the user's limit. */
    private readonly blobs: BlobStore,
    /** Whether the project is the caller's. */
    private readonly hasProject: (projectId: string) => Promise<boolean>,
    private readonly now: () => number = Date.now
  ) {}

  async putPart(ownerId: string, projectId: string, part: string, bytes: Uint8Array): Promise<void> {
    await runAsOwner(ownerId, async () => {
      await this.requireProject(projectId);
      if (await this.isNamed(projectId, part)) {
        throw new Error('That part belongs to saved work and cannot be replaced.');
      }

      const blobKey = await this.blobs.put(bytes, { ownerId, filename: 'saved-work', contentType: 'application/octet-stream' });
      const earlier = await this.partOf(projectId, part);
      const values = { blob_key: blobKey, size: bytes.byteLength, created_at: this.now() };
      await this.db
        .insertInto('saved_work_parts')
        .values({ owner_id: ownerId, project_id: projectId, part, ...values })
        .onConflict((conflict) => conflict.columns(['owner_id', 'project_id', 'part']).doUpdateSet(values))
        .execute();
      this.forgetBlob(earlier?.blob_key);
    });
  }

  async readPart(ownerId: string, projectId: string, part: string): Promise<Uint8Array | null> {
    return runAsOwner(ownerId, async () => {
      const row = await this.partOf(projectId, part);

      return row ? this.blobs.get(row.blob_key) : null;
    });
  }

  async removePart(ownerId: string, projectId: string, part: string): Promise<void> {
    await runAsOwner(ownerId, async () => {
      if (!(await this.isNamed(projectId, part))) {
        await this.dropPart(projectId, part);
      }
    });
  }

  async list(projectId: string): Promise<SavedWork[]> {
    const rows = await this.db.selectFrom('saved_work').selectAll().where('project_id', '=', projectId).orderBy('saved_at', 'desc').execute();
    const parts = await this.db.selectFrom('saved_work_parts').select(['part', 'size']).where('project_id', '=', projectId).execute();
    const sizes = new Map(parts.map((row) => [row.part, Number(row.size)]));
    const partOf = (part: string) => ({ part, bytes: sizes.get(part) ?? 0 });

    return rows.map((row) => ({
      folder: row.folder,
      remoteUrl: row.remote_url,
      branch: row.branch,
      head: row.head,
      bundle: partOf(row.bundle_part),
      files: partOf(row.files_part),
      savedAt: Number(row.saved_at)
    }));
  }

  async commit(ownerId: string, projectId: string, work: Omit<SavedWork, 'savedAt'>, replaces: string | null): Promise<void> {
    await joined(this.db, async () => {
      await this.requireProject(projectId);
      for (const { part, bytes } of [work.bundle, work.files]) {
        const row = await this.partOf(projectId, part);
        if (!row || Number(row.size) !== bytes) {
          throw new Error(`The part ${part} was not uploaded whole.`);
        }
      }

      const earlier = await this.rowOf(projectId, work.folder);
      if ((earlier?.files_part ?? null) !== replaces) {
        throw new Error('Other work is saved for this folder than the one this computer knows, so it was not replaced.');
      }

      const values = {
        remote_url: work.remoteUrl,
        branch: work.branch,
        head: work.head,
        bundle_part: work.bundle.part,
        files_part: work.files.part,
        saved_at: this.now()
      };
      await this.db
        .insertInto('saved_work')
        .values({ owner_id: ownerId, project_id: projectId, folder: work.folder, ...values })
        .onConflict((conflict) => conflict.columns(['owner_id', 'project_id', 'folder']).doUpdateSet(values))
        .execute();

      const stale = await this.db
        .selectFrom('saved_work_parts')
        .select('part')
        .where('project_id', '=', projectId)
        .where('created_at', '<', this.now() - UNUSED_PART_MS)
        .execute();
      const superseded = earlier ? [earlier.bundle_part, earlier.files_part] : [];
      for (const part of new Set([...superseded, ...stale.map((row) => row.part)])) {
        if (!(await this.isNamed(projectId, part))) {
          await this.dropPart(projectId, part);
        }
      }
    });
  }

  async clear(projectId: string, folder: string, replaces: string): Promise<void> {
    await joined(this.db, async () => {
      const row = await this.rowOf(projectId, folder);
      if (!row) {
        return;
      }

      if (row.files_part !== replaces) {
        throw new Error('Other work is saved for this folder than the one this computer knows, so it was not cleared.');
      }

      await this.db.deleteFrom('saved_work').where('project_id', '=', projectId).where('folder', '=', folder).execute();
      for (const part of [row.bundle_part, row.files_part]) {
        if (!(await this.isNamed(projectId, part))) {
          await this.dropPart(projectId, part);
        }
      }
    });
  }

  private async requireProject(projectId: string): Promise<void> {
    if (!(await this.hasProject(projectId))) {
      throw new Error('There is no such project.');
    }
  }

  private async isNamed(projectId: string, part: string): Promise<boolean> {
    const row = await this.db
      .selectFrom('saved_work')
      .select('folder')
      .where('project_id', '=', projectId)
      .where((either) => either.or([either('bundle_part', '=', part), either('files_part', '=', part)]))
      .executeTakeFirst();

    return !!row;
  }

  private rowOf(projectId: string, folder: string) {
    return this.db.selectFrom('saved_work').selectAll().where('project_id', '=', projectId).where('folder', '=', folder).executeTakeFirst();
  }

  private partOf(projectId: string, part: string) {
    return this.db.selectFrom('saved_work_parts').selectAll().where('project_id', '=', projectId).where('part', '=', part).executeTakeFirst();
  }

  private async dropPart(projectId: string, part: string): Promise<void> {
    const row = await this.partOf(projectId, part);
    await this.db.deleteFrom('saved_work_parts').where('project_id', '=', projectId).where('part', '=', part).execute();
    this.forgetBlob(row?.blob_key);
  }

  private forgetBlob(blobKey: string | undefined): void {
    if (blobKey) {
      afterCommit(() => void this.blobs.delete(blobKey).catch((error: unknown) => console.warn('[containers] Could not delete saved work:', error)));
    }
  }
}
