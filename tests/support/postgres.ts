import { randomUUID } from 'node:crypto';
import { Client } from 'pg';

/**
 * The URL of a database of its own for one test file, next to the shared test database: files run side by side, and each one clears the
 * database it uses. Named `rls_<name>`, made beside `rls_test` and owned by the same role (see .github/workflows/check.yml).
 */
export function databaseFor(name: string): string | undefined {
  const base = process.env.PENGY_TEST_POSTGRES;
  if (!base) {
    return undefined;
  }

  const url = new URL(base);
  url.pathname = `/rls_${name}`;

  return url.toString();
}

export interface OwnDatabase {
  url: string;
  drop(): Promise<void>;
}

/** A new, empty database for one test server, when `PENGY_TEST_POSTGRES_CREATE` names a role that may make databases but not skip row security. */
export async function createOwnDatabase(): Promise<OwnDatabase | undefined> {
  const base = process.env.PENGY_TEST_POSTGRES_CREATE;
  if (!base) {
    return undefined;
  }

  const name = `pengy_${randomUUID().replaceAll('-', '')}`;
  const run = async (statement: string) => {
    const client = new Client({ connectionString: base });
    await client.connect();
    try {
      await client.query(statement);
    } finally {
      await client.end();
    }
  };

  await run(`CREATE DATABASE ${name}`);
  const url = new URL(base);
  url.pathname = `/${name}`;

  // Without FORCE, PostgreSQL waits a few seconds for connections that are still closing.
  return { url: url.toString(), drop: () => run(`DROP DATABASE ${name}`) };
}
