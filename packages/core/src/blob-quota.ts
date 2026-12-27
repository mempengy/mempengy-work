import { formatBytes, type StorageLimitCode, type StorageUsage } from '@mempengy/shared/storage-limits';
import type { ExpressionBuilder } from 'kysely';
import type { AppDatabase, AppDb } from './domains';
import { currentOwnerId, isUnscopedNow, LOCAL_OWNER_ID } from './ownership';
import type { BlobMeta, BlobStore } from './storage/contracts/blob';

/** What a server lets a user store. A limit left out is none, which is how the single-user app runs. */
export interface StorageLimits {
  /** Everything one user has stored, in bytes. */
  quotaBytes?: number;
  /** The largest single upload, in bytes. */
  maxUploadBytes?: number;
}

/** A save the server refuses for its size. The message is written for the person, and `code` is for the window. */
export class StorageLimitError extends Error {
  override readonly name = 'StorageLimitError';

  constructor(
    readonly code: StorageLimitCode,
    message: string,
    readonly limitBytes: number,
    readonly usedBytes?: number
  ) {
    super(message);
  }
}

/** Throws unless a save of `size` bytes is within the limits, given what the user has stored now. */
export function assertWithinLimits(size: number, usedBytes: number, limits: StorageLimits): void {
  if (limits.maxUploadBytes !== undefined && size > limits.maxUploadBytes) {
    throw new StorageLimitError(
      'upload_too_large',
      `This file is ${formatBytes(size)}, and the largest the server accepts is ${formatBytes(limits.maxUploadBytes)}.`,
      limits.maxUploadBytes
    );
  }

  if (limits.quotaBytes !== undefined && usedBytes + size > limits.quotaBytes) {
    throw new StorageLimitError(
      'quota_exceeded',
      `Saving this would pass your storage limit: you are using ${formatBytes(usedBytes)} of ${formatBytes(limits.quotaBytes)}. Delete something to make room.`,
      limits.quotaBytes,
      usedBytes
    );
  }
}

/** Rows in a namespace and the ones nested in it: `a/b` is inside `a`. A range, so that no character of a name means anything special. */
const inScope = (scope: string) => (eb: ExpressionBuilder<AppDatabase, 'blob_usage'>) =>
  scope ? eb.or([eb('scope', '=', scope), eb.and([eb('scope', '>=', `${scope}/`), eb('scope', '<', `${scope}0`)])]) : eb.lit(true);

/**
 * What each stored blob is worth to its owner. A row per blob makes a user's usage a sum, lets a user's blobs be found and removed
 * without listing the bucket, and is the one place a quota is read. It goes through the app database, so each call is about the current
 * user, as every other query is.
 */
export class BlobLedger {
  constructor(private readonly db: AppDb) {}

  async usedBytes(scope = ''): Promise<number> {
    const row = await this.db
      .selectFrom('blob_usage')
      .select((eb) => eb.fn.sum<number>('size').as('total'))
      .where(inScope(scope))
      .executeTakeFirst();

    return Number(row?.total ?? 0);
  }

  async record(scope: string, blobKey: string, size: number): Promise<void> {
    await this.db.insertInto('blob_usage').values({ blob_key: blobKey, scope, size, created_at: Date.now() }).execute();
  }

  async forget(blobKey: string): Promise<void> {
    await this.db.deleteFrom('blob_usage').where('blob_key', '=', blobKey).execute();
  }

  async keysIn(scope: string): Promise<string[]> {
    const rows = await this.db.selectFrom('blob_usage').select('blob_key').where(inScope(scope)).execute();

    return rows.map((row) => row.blob_key);
  }

  async forgetScope(scope: string): Promise<void> {
    await this.db.deleteFrom('blob_usage').where(inScope(scope)).execute();
  }
}

/**
 * Keeps the ledger and the limits for a store: a save is refused when it is too large or would pass the user's quota, and each save and
 * deletion is written to the ledger. A user's `size` and `clear` are about their own blobs; the local user (the single-user app) and
 * system work see the whole store, as before. Blobs saved before the ledger existed are in no one's usage.
 */
export function trackBlobs(store: BlobStore, ledger: BlobLedger, limits: () => StorageLimits, scope = ''): BlobStore {
  const isWholeStore = () => isUnscopedNow() || currentOwnerId() === LOCAL_OWNER_ID;

  return {
    put: async (bytes: Uint8Array, meta: BlobMeta) => {
      const current = limits();
      if (current.quotaBytes !== undefined || current.maxUploadBytes !== undefined) {
        assertWithinLimits(bytes.byteLength, current.quotaBytes === undefined ? 0 : await ledger.usedBytes(), current);
      }

      const key = await store.put(bytes, meta);
      try {
        await ledger.record(scope, key, bytes.byteLength);
      } catch (error) {
        await store.delete(key).catch(() => undefined);
        throw error;
      }

      return key;
    },
    get: (key) => store.get(key),
    stream: (key) => store.stream(key),
    meta: (key) => store.meta(key),
    delete: async (key) => {
      await store.delete(key);
      await ledger.forget(key);
    },
    size: () => (isWholeStore() ? store.size() : ledger.usedBytes(scope)),
    clear: async () => {
      if (isWholeStore()) {
        await store.clear();
        await ledger.forgetScope(scope);

        return;
      }

      for (const key of await ledger.keysIn(scope)) {
        await store.delete(key);
        await ledger.forget(key);
      }
    },
    scope: (namespace) => trackBlobs(store.scope(namespace), ledger, limits, scope ? `${scope}/${namespace}` : namespace)
  };
}

/** What the current user has stored and what they may store, for a readout. */
export async function storageUsageOf(ledger: BlobLedger, limits: StorageLimits): Promise<StorageUsage> {
  return {
    usedBytes: await ledger.usedBytes(),
    ...(limits.quotaBytes === undefined ? {} : { quotaBytes: limits.quotaBytes }),
    ...(limits.maxUploadBytes === undefined ? {} : { maxUploadBytes: limits.maxUploadBytes })
  };
}
