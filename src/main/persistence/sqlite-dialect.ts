import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import {
  CompiledQuery,
  SqliteAdapter,
  SqliteIntrospector,
  SqliteQueryCompiler,
  type DatabaseConnection,
  type DatabaseIntrospector,
  type Dialect,
  type DialectAdapter,
  type Driver,
  type Kysely,
  type QueryCompiler,
  type QueryResult
} from 'kysely';

class AsyncMutex {
  private tail: Promise<void> = Promise.resolve();

  async acquire(): Promise<() => void> {
    let release!: () => void;
    const next = new Promise<void>((resolve) => {
      release = resolve;
    });
    const prev = this.tail;
    this.tail = prev.then(() => next);
    await prev;

    return release;
  }
}

class NodeSqliteConnection implements DatabaseConnection {
  constructor(private readonly db: DatabaseSync) {}

  async executeQuery<Row>(compiledQuery: CompiledQuery): Promise<QueryResult<Row>> {
    const { sql, parameters } = compiledQuery;
    const params = parameters.map((value) => (typeof value === 'boolean' ? (value ? 1 : 0) : value)) as SQLInputValue[];
    const stmt = this.db.prepare(sql);
    const hasResults = /^\s*(SELECT|PRAGMA|WITH|EXPLAIN)\b/i.test(sql) || /\bRETURNING\b/i.test(sql);

    if (hasResults) {
      // Normalize node:sqlite null-prototype rows into plain objects to match PostgreSQL drivers.
      const rows = (stmt.all(...params) as Row[]).map((row) => ({ ...row }));

      return { rows };
    }

    const result = stmt.run(...params);

    return {
      rows: [],
      numAffectedRows: BigInt(result.changes),
      insertId: result.lastInsertRowid !== undefined ? BigInt(result.lastInsertRowid) : undefined
    };
  }

  async *streamQuery<Row>(_compiledQuery: CompiledQuery, _chunkSize?: number): AsyncIterableIterator<QueryResult<Row>> {
    throw new Error('Streaming queries are not supported by the node:sqlite dialect.');
  }
}

class NodeSqliteDriver implements Driver {
  private readonly mutex = new AsyncMutex();
  private readonly connection: NodeSqliteConnection;
  private releaseLock: (() => void) | null = null;

  constructor(private readonly db: DatabaseSync) {
    this.connection = new NodeSqliteConnection(db);
  }

  async init(): Promise<void> {
    // Initialization handled by openNodeSqliteDatabase.
  }

  async acquireConnection(): Promise<DatabaseConnection> {
    this.releaseLock = await this.mutex.acquire();

    return this.connection;
  }

  async beginTransaction(connection: DatabaseConnection): Promise<void> {
    await connection.executeQuery(CompiledQuery.raw('BEGIN IMMEDIATE'));
  }

  async commitTransaction(connection: DatabaseConnection): Promise<void> {
    await connection.executeQuery(CompiledQuery.raw('COMMIT'));
  }

  async rollbackTransaction(connection: DatabaseConnection): Promise<void> {
    await connection.executeQuery(CompiledQuery.raw('ROLLBACK'));
  }

  async releaseConnection(_connection: DatabaseConnection): Promise<void> {
    const release = this.releaseLock;
    this.releaseLock = null;
    release?.();
  }

  async destroy(): Promise<void> {
    this.db.close();
  }
}

/** Kysely Dialect backed by Node's built-in `node:sqlite` (`DatabaseSync`), with serialized async connection access. */
export class NodeSqliteDialect implements Dialect {
  constructor(private readonly db: DatabaseSync) {}

  createAdapter(): DialectAdapter {
    return new SqliteAdapter();
  }

  createDriver(): Driver {
    return new NodeSqliteDriver(this.db);
  }

  createIntrospector(db: Kysely<unknown>): DatabaseIntrospector {
    return new SqliteIntrospector(db);
  }

  createQueryCompiler(): QueryCompiler {
    return new SqliteQueryCompiler();
  }
}

/** Executes raw multi-statement SQL directly on the underlying `DatabaseSync` connection (used for migrations & PRAGMAs). */
export function execRawSqlite(db: DatabaseSync, sql: string): void {
  db.exec(sql);
}
