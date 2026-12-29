import { mkdirSync, rmSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { joiningDialect, runJoined } from '../../../transactions';
import type { LibraryBackend, RdbmsOpenOptions, RdbmsProvider } from '../../../contracts/rdbms';
import { sqliteCompiler, sqlitePrimitives } from './capabilities';
import { NodeSqliteDialect } from './dialect';
import { createSqliteFeatureOpener } from './features';

function resolveSqlitePath(url: string, options?: RdbmsOpenOptions): string {
  const stripped = url.replace(/^sqlite:(\/\/)?/i, '');
  if (stripped) {
    return stripped;
  }

  return options?.defaultPath ?? ':memory:';
}

export class SqliteProvider implements RdbmsProvider {
  readonly id = 'sqlite';
  readonly schemes = ['sqlite:'] as const;

  async open(url: string, options?: RdbmsOpenOptions): Promise<LibraryBackend> {
    const path = resolveSqlitePath(url, options);
    if (path !== ':memory:') {
      mkdirSync(dirname(path), { recursive: true });
    }

    const raw = new DatabaseSync(path);
    try {
      raw.exec('PRAGMA journal_mode = WAL');
      raw.exec('PRAGMA foreign_keys = OFF');

      return {
        dialect: joiningDialect(new NodeSqliteDialect(raw), { key: raw }),
        runJoined: (db, work) => runJoined(db, raw, work),
        primitives: sqlitePrimitives,
        compiler: sqliteCompiler,
        estimateDatabaseBytes: () => {
          const row = raw.prepare('SELECT page_count * page_size AS n FROM pragma_page_count, pragma_page_size').get();

          return Number(row?.n ?? 0);
        },
        afterMigrations: () => {
          raw.exec('PRAGMA foreign_keys = ON');
        },
        openFeature: createSqliteFeatureOpener(path === ':memory:' ? undefined : options?.featureDir)
      };
    } catch (error) {
      raw.close();
      throw error;
    }
  }

  async clear(url: string, options?: RdbmsOpenOptions): Promise<void> {
    const path = resolveSqlitePath(url, options);
    if (path !== ':memory:') {
      for (const suffix of ['', '-wal', '-shm']) {
        rmSync(`${path}${suffix}`, { force: true });
      }
    }

    if (options?.featureDir) {
      rmSync(options.featureDir, { recursive: true, force: true });
    }
  }
}
