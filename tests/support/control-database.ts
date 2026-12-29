// The app database as a server with containers has it: SQLite in memory, or PostgreSQL with row security when one is configured.
import { afterEach } from 'node:test';
import { openAppDatabase, type AppDb } from '@mempengy/core/domains';
import { storageRegistry, type LibraryBackend } from '@mempengy/core/storage';
import { databaseFor } from './postgres';

const opened: AppDb[] = [];

export interface ControlDatabase {
  appDb: AppDb;
  backend: LibraryBackend;
}

/** A new, empty database, closed after the test. `name` is the Postgres database of this test file. */
export async function openControlDatabase(name: string): Promise<ControlDatabase> {
  const url = databaseFor(name);
  if (url) {
    await storageRegistry.clearDatabase(url);
  }

  const backend = await storageRegistry.openDatabase(url ?? 'sqlite::memory:');
  const appDb = await openAppDatabase(backend);
  opened.push(appDb);

  return { appDb, backend };
}

afterEach(async () => {
  for (const appDb of opened.splice(0)) {
    await appDb.destroy();
  }
});
