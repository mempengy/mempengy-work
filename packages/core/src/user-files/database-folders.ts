import { existsSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { mkdir, rm } from 'node:fs/promises';
import { join, sep } from 'node:path';
import type { AppDb } from '../domains';
import { runAsOwner } from '../ownership';
import type { BlobStore } from '../storage';
import { fingerprintOf, packFolder, unpackFolder } from './folder-archive';

interface FolderRow {
  name: string;
  fingerprint: string;
  blob_key: string;
}

export interface DatabaseFoldersOptions {
  db: AppDb;
  ownerId: string;
  blobs: BlobStore;
  /** This user's copies on this server's disk. Nothing is lost when it is deleted. */
  root: string;
  onSaved(): void;
}

/**
 * A user's folders as archives in the blob store, with a row that says which is current. The copies under `root` are what is read and
 * changed. Call one method at a time.
 */
export class DatabaseFolders {
  /** The version of each folder that is under `root`. */
  private readonly copies = new Map<string, string>();
  /** Changed here and not saved yet: what the database says of these is older. */
  readonly unsaved = new Set<string>();

  constructor(private readonly options: DatabaseFoldersOptions) {}

  get root(): string {
    return this.options.root;
  }

  /** Makes the copies match the database and gives the names of those that differ. */
  async refresh(): Promise<string[]> {
    const rows = await this.rows();
    const changed: string[] = [];
    for (const row of rows) {
      if (!this.unsaved.has(row.name) && this.copies.get(row.name) !== row.fingerprint && (await this.fetch(row))) {
        changed.push(row.name);
      }
    }

    const current = new Set(rows.map((row) => row.name));
    for (const name of this.copies.keys()) {
      if (!current.has(name) && !this.unsaved.has(name)) {
        this.drop(name);
        changed.push(name);
      }
    }

    return changed;
  }

  /** Takes up the copies an earlier run left, those that are still right, and deletes the rest. */
  async open(): Promise<void> {
    await mkdir(this.root, { recursive: true });
    const rows = await this.rows();
    for (const { name, fingerprint } of rows) {
      const isRight = existsSync(this.pathOf(name)) && (await fingerprintOf(this.pathOf(name)).catch(() => undefined)) === fingerprint;
      if (isRight) {
        this.copies.set(name, fingerprint);
      }
    }

    this.prune(this.root, [...this.copies.keys()].map(this.pathOf));
    await this.refresh();
  }

  async save(name: string): Promise<void> {
    const { db, ownerId, blobs } = this.options;
    const { bytes, fingerprint } = await packFolder(this.pathOf(name));
    if (this.copies.get(name) === fingerprint) {
      return;
    }

    await this.asOwner(async () => {
      const earlier = await this.rowOf(name);
      const blobKey = await blobs.put(bytes, { ownerId, filename: `${name.split('/').at(-1)}.folder.gz`, contentType: 'application/gzip' });
      try {
        const values = { fingerprint, blob_key: blobKey, size: bytes.byteLength, updated_at: Date.now() };
        await db
          .insertInto('user_folders')
          .values({ owner_id: ownerId, name, ...values })
          .onConflict((conflict) => conflict.columns(['owner_id', 'name']).doUpdateSet(values))
          .execute();
      } catch (error) {
        await blobs.delete(blobKey).catch(() => undefined);
        throw error;
      }

      await this.forgetBlob(earlier);
    });
    this.copies.set(name, fingerprint);
    this.options.onSaved();
  }

  async remove(name: string): Promise<void> {
    await this.asOwner(async () => {
      const earlier = await this.rowOf(name);
      await this.options.db.deleteFrom('user_folders').where('name', '=', name).execute();
      await this.forgetBlob(earlier);
    });
    this.copies.delete(name);
    this.options.onSaved();
  }

  /** Puts back the folder as the database has it, after a change that could not be saved. */
  async revert(name: string): Promise<void> {
    this.drop(name);
    const row = await this.asOwner(() => this.rowOf(name));
    if (row) {
      await this.fetch(row);
    }
  }

  /** False when another server replaced the version meanwhile: its notice brings this server to the new one. */
  private async fetch({ name, fingerprint, blob_key }: FolderRow): Promise<boolean> {
    const bytes = await this.asOwner(() => this.options.blobs.get(blob_key));
    if (!bytes) {
      console.warn(`[user files] The files of ${name} are not in the blob store.`);

      return false;
    }

    const incoming = `${this.pathOf(name)}.incoming`;
    await rm(incoming, { recursive: true, force: true });
    await unpackFolder(bytes, fingerprint, incoming);
    // From here nothing waits, so nobody sees the folder half replaced, and a change made here meanwhile is not lost.
    if (this.unsaved.has(name)) {
      rmSync(incoming, { recursive: true, force: true });

      return false;
    }

    rmSync(this.pathOf(name), { recursive: true, force: true });
    renameSync(incoming, this.pathOf(name));
    this.copies.set(name, fingerprint);

    return true;
  }

  private drop(name: string): void {
    rmSync(this.pathOf(name), { recursive: true, force: true });
    this.copies.delete(name);
  }

  private readonly pathOf = (name: string): string => join(this.options.root, name);

  /** Deletes what is in none of the `kept` folders. */
  private prune(dir: string, kept: string[]): void {
    for (const entry of readdirSync(dir)) {
      const path = join(dir, entry);
      if (kept.some((folder) => folder.startsWith(path + sep))) {
        this.prune(path, kept);
      } else if (!kept.includes(path)) {
        rmSync(path, { recursive: true, force: true });
      }
    }
  }

  private rows(): Promise<FolderRow[]> {
    return this.asOwner(() => this.options.db.selectFrom('user_folders').select(['name', 'fingerprint', 'blob_key']).execute());
  }

  private rowOf(name: string): Promise<FolderRow | undefined> {
    return this.options.db.selectFrom('user_folders').select(['name', 'fingerprint', 'blob_key']).where('name', '=', name).executeTakeFirst();
  }

  /** A blob left behind costs space and nothing else, so failing to delete one does not undo the change. */
  private async forgetBlob(row: FolderRow | undefined): Promise<void> {
    await (row &&
      this.options.blobs.delete(row.blob_key).catch((error: unknown) => console.warn(`[user files] Could not delete an old version of ${row.name}:`, error)));
  }

  private asOwner<Result>(work: () => Promise<Result>): Promise<Result> {
    return runAsOwner(this.options.ownerId, work);
  }
}
