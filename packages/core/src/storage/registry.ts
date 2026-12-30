import { runUnscoped } from '../ownership';
import { Kysely } from 'kysely';
import type { BlobOpenOptions, BlobProvider, BlobStore } from './contracts/blob';
import type { NamedMigrations } from './contracts/migration';
import type { DatabaseBackend, DatabaseHandle, LibraryBackend, RdbmsOpenOptions, RdbmsProvider } from './contracts/rdbms';
import { runNamedMigrations } from './migrator';
import { createBuiltinBlobProviders, createBuiltinRdbmsProviders, DEFAULT_BLOB_SCHEME, DEFAULT_RDBMS_SCHEME } from './providers';

export interface DomainMigrationSpec {
  readonly id: string;
  readonly migrations: NamedMigrations;
}

function schemeOf(url: string): string {
  const match = /^([a-z][a-z0-9+.-]*:)/i.exec(url.trim());
  if (!match) {
    throw new Error(`Storage URL must include a scheme (e.g. "sqlite:", "postgres:", "file:", "memory:").`);
  }

  return match[1].toLowerCase();
}

export interface StorageRegistryOptions {
  rdbmsProviders?: readonly RdbmsProvider[];
  blobProviders?: readonly BlobProvider[];
}

/**
 * Single entry point for opening RDBMS and Blob storage backends.
 * New providers are onboarded solely inside `packages/core/src/storage/providers/`.
 */
export class StorageRegistry {
  private readonly rdbmsByScheme = new Map<string, RdbmsProvider>();
  private readonly blobByScheme = new Map<string, BlobProvider>();

  constructor(options: StorageRegistryOptions = {}) {
    for (const provider of options.rdbmsProviders ?? createBuiltinRdbmsProviders()) {
      this.registerRdbms(provider);
    }

    for (const provider of options.blobProviders ?? createBuiltinBlobProviders()) {
      this.registerBlob(provider);
    }
  }

  registerRdbms(provider: RdbmsProvider): void {
    for (const scheme of provider.schemes) {
      const normalized = scheme.toLowerCase();
      if (this.rdbmsByScheme.has(normalized)) {
        throw new Error(`RDBMS scheme "${normalized}" is already registered.`);
      }

      this.rdbmsByScheme.set(normalized, provider);
    }
  }

  registerBlob(provider: BlobProvider): void {
    for (const scheme of provider.schemes) {
      const normalized = scheme.toLowerCase();
      if (this.blobByScheme.has(normalized)) {
        throw new Error(`Blob storage scheme "${normalized}" is already registered.`);
      }

      this.blobByScheme.set(normalized, provider);
    }
  }

  async openDatabase(url?: string, options?: RdbmsOpenOptions): Promise<LibraryBackend> {
    const resolved = url?.trim() || `${DEFAULT_RDBMS_SCHEME}${options?.defaultPath ?? ':memory:'}`;
    const scheme = schemeOf(resolved);
    const provider = this.rdbmsByScheme.get(scheme);
    if (!provider) {
      throw new Error(`Unsupported database URL protocol: ${scheme}`);
    }

    return provider.open(resolved, options);
  }

  async openBlobStore(url?: string, options?: BlobOpenOptions): Promise<BlobStore> {
    const resolved = url?.trim() || (options?.defaultDir ? `${DEFAULT_BLOB_SCHEME}${options.defaultDir}` : 'memory:');
    const scheme = schemeOf(resolved);
    const provider = this.blobByScheme.get(scheme);
    if (!provider) {
      throw new Error(`Unsupported blob storage URL protocol: ${scheme}`);
    }

    return provider.open(resolved, options);
  }

  async clearDatabase(url?: string, options?: RdbmsOpenOptions): Promise<void> {
    const resolved = url?.trim() || `${DEFAULT_RDBMS_SCHEME}${options?.defaultPath ?? ':memory:'}`;
    const scheme = schemeOf(resolved);
    const provider = this.rdbmsByScheme.get(scheme);
    if (!provider) {
      throw new Error(`Unsupported database URL protocol: ${scheme}`);
    }

    await provider.clear?.(resolved, options);
  }

  async clearBlobStore(url?: string, options?: BlobOpenOptions): Promise<void> {
    const store = await this.openBlobStore(url, options);
    await store.clear();
  }

  /** Returns a synchronous `BlobStore` proxy that lazily opens the underlying provider on first call. */
  createLazyBlobStore(url?: string, options?: BlobOpenOptions): BlobStore {
    let pending: Promise<BlobStore> | undefined;
    const ready = () => (pending ??= this.openBlobStore(url, options));

    const wrap = (resolveStore: () => Promise<BlobStore>): BlobStore => ({
      put: async (bytes, meta) => {
        const store = await resolveStore();

        return store.put(bytes, meta);
      },
      get: async (key) => {
        const store = await resolveStore();

        return store.get(key);
      },
      stream: async (key) => {
        const store = await resolveStore();

        return store.stream(key);
      },
      meta: async (key) => {
        const store = await resolveStore();

        return store.meta(key);
      },
      delete: async (key) => {
        const store = await resolveStore();

        return store.delete(key);
      },
      size: async () => {
        const store = await resolveStore();

        return store.size();
      },
      clear: async () => {
        const store = await resolveStore();

        return store.clear();
      },
      scope: (namespace) =>
        wrap(async () => {
          const store = await resolveStore();

          return store.scope(namespace);
        })
    });

    return wrap(ready);
  }
}

export const storageRegistry = new StorageRegistry();

/**
 * Opens the application database and runs each domain's own migrations in dependency order.
 * Every domain tracks its own migration history (`migrations_<domainId>`).
 */
export async function openDatabaseHandle<Schema>(backend: DatabaseBackend, domains: readonly DomainMigrationSpec[]): Promise<DatabaseHandle<Schema>> {
  const db = Object.assign(new Kysely<Schema>({ dialect: backend.dialect }), {
    primitives: backend.primitives,
    compiler: backend.compiler
  });
  try {
    // Migrations set up every user's tables, so they run with no owner filter.
    await runUnscoped(async () => {
      for (const domain of domains) {
        await runNamedMigrations(db as unknown as Kysely<unknown>, domain.migrations, backend.compiler, {
          migrationTableName: `migrations_${domain.id}`
        });
      }
    });

    await backend.afterMigrations?.();

    return db;
  } catch (error) {
    await db.destroy();
    throw error;
  }
}
