// Looking at the stores without changing them: whether the database answers, who it thinks this server is, and whether the blob store
// takes and returns a file. For `doctor` and `/readyz`.
import { sql, type Kysely } from 'kysely';
import { runUnscoped } from '../ownership';
import { openDatabaseHandle, storageRegistry } from './registry';

export interface DatabaseProbe {
  /** What the address says the database is, for a sentence: `postgres`, `mysql`, or `file` for the built-in one. */
  kind: string;
  /** The role the server connects as, where the engine has roles. */
  role?: { name: string; bypassesRowSecurity: boolean };
}

/** Opens the database without migrating it, asks it one thing, and closes it. Throws what the driver says when it cannot. */
export async function probeDatabase(url: string | undefined, defaultPath: string): Promise<DatabaseProbe> {
  const backend = await storageRegistry.openDatabase(url, { defaultPath });
  const handle = await openDatabaseHandle(backend, []);
  try {
    // Asked about the server itself, by no user: the same for the role below.
    await runUnscoped(() => sql`select 1`.execute(handle));
    if (/^postgres/.test(url ?? '')) {
      const result = await runUnscoped(() =>
        sql<{
          name: string;
          bypasses: boolean;
        }>`select current_user as name, (rolsuper or rolbypassrls) as bypasses from pg_roles where rolname = current_user`.execute(handle)
      );
      const row = result.rows[0];

      return { kind: 'postgres', role: row ? { name: row.name, bypassesRowSecurity: row.bypasses } : undefined };
    }

    return { kind: /^mysql/.test(url ?? '') ? 'mysql' : 'file' };
  } finally {
    await handle.destroy();
  }
}

/** Whether an open database answers a query: what a readiness check asks. */
export async function isDatabaseReady(db: object): Promise<boolean> {
  try {
    // A readiness check has no user behind it, and reads nothing of anyone's.
    await runUnscoped(() => sql`select 1`.execute(db as Kysely<unknown>));

    return true;
  } catch {
    return false;
  }
}

/** Writes a small object, reads it back and removes it. Throws a plain reason when any step fails. */
export async function probeBlobStore(url: string | undefined, defaultDir: string): Promise<void> {
  const opened = await storageRegistry.openBlobStore(url, { defaultDir });
  const store = opened.scope('doctor');
  const key = await store.put(new TextEncoder().encode('probe'), { contentType: 'text/plain', ownerId: 'doctor' });
  try {
    const back = await store.get(key);
    if (!back || new TextDecoder().decode(back) !== 'probe') {
      throw new Error('what was written did not read back');
    }
  } finally {
    await store.delete(key);
  }
}
