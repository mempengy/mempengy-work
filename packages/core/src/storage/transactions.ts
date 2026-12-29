// Transactions that join: while `runJoined` is under way, every query and every transaction made on the same database by the code it
// runs uses its one connection. So a data operation, written as if it ran alone, becomes part of the caller's transaction, and SQLite's
// single connection is never waited for by the code that holds it. A transaction started inside becomes a savepoint, so it still undoes
// only its own changes when it fails.
import { AsyncLocalStorage } from 'node:async_hooks';
import { CompiledQuery, type DatabaseConnection, type Dialect, type Driver, type Kysely, type QueryResult, type TransactionSettings } from 'kysely';

const DEFAULT_SEARCH_PATH = 'DEFAULT';

/** One open transaction that others join. */
interface Held {
  /** Which database it is of: a query on another one does not join. */
  key: unknown;
  connection: DatabaseConnection;
  isOpen: boolean;
  /** The schema the connection looks in now (Postgres), so it is changed only when a query is of another. */
  searchPath: string | undefined;
  /** Who the connection was last told is asking (`SessionScope.key`), once it was told. */
  scopeKey: string | undefined;
  /** The savepoints under way, oldest first. */
  savepoints: { name: string; isReleased: boolean }[];
  savepointCount: number;
  /** One statement at a time on the connection, as a pool would give. */
  tail: Promise<unknown>;
  afterCommit: (() => void)[];
  outer: Held | undefined;
}

const open = new AsyncLocalStorage<Held>();

function heldFor(key: unknown): Held | undefined {
  let held = open.getStore();
  while (held && (!held.isOpen || held.key !== key)) {
    held = held.outer;
  }

  return held;
}

/** Runs `work` once what the caller is part of is committed, or now when it is part of nothing. Dropped when that is rolled back. */
export function afterCommit(work: () => void): void {
  let held = open.getStore();
  while (held && !held.isOpen) {
    held = held.outer;
  }

  if (held) {
    held.afterCommit.push(work);
  } else {
    work();
  }
}

/** Who is asking, for an engine whose database narrows rows by what its connection was told. */
export interface SessionScope {
  key: string;
  /** Tells the connection, until the transaction ends. */
  statement: CompiledQuery;
}

class JoinedConnection implements DatabaseConnection {
  constructor(
    readonly held: Held,
    /** The schema this database's queries are of, on an engine that has them. */
    private readonly searchPath: string | undefined,
    private readonly readScope: (() => SessionScope) | undefined
  ) {}

  executeQuery<Row>(query: CompiledQuery): Promise<QueryResult<Row>> {
    // Read where the query was made: the connection was told who asks when the transaction began, and code inside one may ask as
    // somebody else, or as nobody in particular.
    const scope = this.readScope?.();
    const result = this.held.tail.then(async () => {
      if (scope && this.held.scopeKey !== scope.key) {
        await this.held.connection.executeQuery(scope.statement);
        this.held.scopeKey = scope.key;
      }

      if (this.searchPath !== undefined && this.held.searchPath !== this.searchPath) {
        const path = this.searchPath === DEFAULT_SEARCH_PATH ? this.searchPath : `"${this.searchPath}"`;
        await this.held.connection.executeQuery(CompiledQuery.raw(`SET LOCAL search_path TO ${path}`));
        this.held.searchPath = this.searchPath;
      }

      return this.held.connection.executeQuery<Row>(query);
    });
    this.held.tail = result.catch(() => undefined);

    return result;
  }

  streamQuery<Row>(query: CompiledQuery, chunkSize?: number): AsyncIterableIterator<QueryResult<Row>> {
    return this.held.connection.streamQuery<Row>(query, chunkSize ?? 100);
  }
}

class JoiningDriver implements Driver {
  constructor(
    private readonly inner: Driver,
    private readonly key: unknown,
    private readonly searchPath: string | undefined,
    private readonly readScope: (() => SessionScope) | undefined
  ) {}

  init(): Promise<void> {
    return this.inner.init();
  }

  async acquireConnection(): Promise<DatabaseConnection> {
    const held = heldFor(this.key);

    return held ? new JoinedConnection(held, this.searchPath, this.readScope) : this.inner.acquireConnection();
  }

  async beginTransaction(connection: DatabaseConnection, settings: TransactionSettings): Promise<void> {
    if (!(connection instanceof JoinedConnection)) {
      return this.inner.beginTransaction(connection, settings);
    }

    const { held } = connection;
    const savepoint = { name: `pengy_join_${++held.savepointCount}`, isReleased: false };
    await connection.executeQuery(CompiledQuery.raw(`SAVEPOINT ${savepoint.name}`));
    held.savepoints.push(savepoint);
    savepointOf.set(connection, savepoint);
  }

  async commitTransaction(connection: DatabaseConnection): Promise<void> {
    if (!(connection instanceof JoinedConnection)) {
      return this.inner.commitTransaction(connection);
    }

    const { held } = connection;
    const savepoint = savepointOf.get(connection)!;
    savepoint.isReleased = true;
    // Releasing one releases those made after it, so one that ends before a later one waits for that one.
    while (held.savepoints.at(-1)?.isReleased) {
      await connection.executeQuery(CompiledQuery.raw(`RELEASE SAVEPOINT ${held.savepoints.pop()!.name}`));
    }
  }

  async rollbackTransaction(connection: DatabaseConnection): Promise<void> {
    if (!(connection instanceof JoinedConnection)) {
      return this.inner.rollbackTransaction(connection);
    }

    const { held } = connection;
    const savepoint = savepointOf.get(connection)!;
    const index = held.savepoints.indexOf(savepoint);
    // This also undoes what was made after it; one of those that then ends finds its savepoint gone and fails the whole.
    await connection.executeQuery(CompiledQuery.raw(`ROLLBACK TO SAVEPOINT ${savepoint.name}`));
    await connection.executeQuery(CompiledQuery.raw(`RELEASE SAVEPOINT ${savepoint.name}`));
    held.savepoints.splice(index);
    // What the connection was told since the savepoint was undone with it.
    held.searchPath = undefined;
    held.scopeKey = undefined;
  }

  async releaseConnection(connection: DatabaseConnection): Promise<void> {
    if (!(connection instanceof JoinedConnection)) {
      await this.inner.releaseConnection(connection);
    }
  }

  destroy(): Promise<void> {
    return this.inner.destroy();
  }
}

// oxlint-disable-next-line user-scopes/no-module-state -- keyed by a transaction's own connection object and gone with it: nobody's.
const savepointOf = new WeakMap<JoinedConnection, { name: string; isReleased: boolean }>();

export interface JoinOptions {
  /** Which database the dialect connects to: dialects with the same key join each other's transactions. */
  key: unknown;
  /** For an engine with schemas: the one this dialect's queries are of, or `null` for the connection's own. */
  schema?: string | null;
  /** For an engine with row security: who is asking where a query is made. */
  readScope?: () => SessionScope;
}

/** The dialect, with its queries joining a transaction opened by `runJoined` on the same database. */
export function joiningDialect(dialect: Dialect, { key, schema, readScope }: JoinOptions): Dialect {
  const searchPath = schema === undefined ? undefined : (schema ?? DEFAULT_SEARCH_PATH);

  return {
    // Kysely hands out one connection at a time for an engine that has one, which what joins would wait for. The engine's own driver
    // already does the waiting, so Kysely is told there may be several.
    createAdapter: () => Object.create(dialect.createAdapter(), { supportsMultipleConnections: { value: true } }),
    createDriver: () => new JoiningDriver(dialect.createDriver(), key, searchPath, readScope),
    createIntrospector: (db) => dialect.createIntrospector(db),
    createQueryCompiler: () => dialect.createQueryCompiler()
  };
}

/**
 * Runs `work` in one transaction of `db`, which everything it does on that database joins, on `db` or on any other handle to it. `db`
 * has to be of a dialect made by `joiningDialect` with `key`. Started inside another, it is a savepoint of it.
 */
export async function runJoined<Schema, Result>(db: Kysely<Schema>, key: unknown, work: () => Promise<Result>): Promise<Result> {
  if (heldFor(key)) {
    return db.transaction().execute(() => work());
  }

  let committed: (() => void)[] = [];
  const result = await db.transaction().execute(async (transaction) => {
    let connection!: DatabaseConnection;
    await transaction.getExecutor().provideConnection(async (given) => {
      connection = given;
    });
    const held: Held = {
      key,
      connection,
      isOpen: true,
      searchPath: DEFAULT_SEARCH_PATH,
      scopeKey: undefined,
      savepoints: [],
      savepointCount: 0,
      tail: Promise.resolve(),
      afterCommit: [],
      outer: open.getStore()
    };
    try {
      const value = await open.run(held, work);
      committed = held.afterCommit;

      return value;
    } finally {
      // Whatever was started and left running takes a connection of its own from here on.
      held.isOpen = false;
      await held.tail;
    }
  });
  for (const callback of committed) {
    callback();
  }

  return result;
}
