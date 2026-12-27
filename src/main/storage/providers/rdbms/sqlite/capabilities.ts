import { sql, type Kysely } from 'kysely';
import type { FullTextColumnDef, FullTextIndexDef } from '../../../contracts/schema';
import type { QueryPrimitives } from '../../../contracts/rdbms';
import { insertReturningId, searchWords } from '../../../helpers';
import { createSchemaCompiler } from '../../../schema-compiler';

function quoteIdent(identifier: string): string {
  return `"${identifier.replaceAll('"', '""')}"`;
}

function quoteLiteral(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

function normalizeColumn(entry: string | FullTextColumnDef): FullTextColumnDef {
  return typeof entry === 'string' ? { column: entry } : entry;
}

function ftsValueExpr(entry: FullTextColumnDef, rowPrefix: 'NEW' | 'OLD'): string {
  const ref = `${rowPrefix}.${quoteIdent(entry.column)}`;
  const base = entry.jsonField ? `coalesce(json_extract(${ref}, ${quoteLiteral(`$.${entry.jsonField}`)}), '')` : `coalesce(${ref}, '')`;
  if (!entry.whenIn) {
    return base;
  }

  const values = entry.whenIn.values.map(quoteLiteral).join(', ');

  return `CASE WHEN ${rowPrefix}.${quoteIdent(entry.whenIn.column)} IN (${values}) THEN ${base} ELSE '' END`;
}

async function createSqliteFullTextIndex(db: Kysely<unknown>, table: string, index: FullTextIndexDef): Promise<void> {
  const columns = index.columns.map(normalizeColumn);
  const ftsColumnNames = columns.map((entry) => quoteIdent(entry.as ?? entry.column)).join(', ');
  const watchedColumns = [...new Set(columns.flatMap((entry) => (entry.whenIn ? [entry.column, entry.whenIn.column] : [entry.column])))];
  const watchedList = watchedColumns.map(quoteIdent).join(', ');
  const newValues = columns.map((entry) => ftsValueExpr(entry, 'NEW')).join(', ');
  const indexIdent = quoteIdent(index.name);
  const tableIdent = quoteIdent(table);

  const statements = [
    `CREATE VIRTUAL TABLE IF NOT EXISTS ${indexIdent} USING fts5(${ftsColumnNames}, tokenize = 'unicode61 remove_diacritics 2')`,
    `CREATE TRIGGER IF NOT EXISTS ${quoteIdent(`${index.name}_ai`)} AFTER INSERT ON ${tableIdent} BEGIN
      INSERT INTO ${indexIdent} (rowid, ${ftsColumnNames}) VALUES (NEW.rowid, ${newValues});
    END`,
    `CREATE TRIGGER IF NOT EXISTS ${quoteIdent(`${index.name}_au`)} AFTER UPDATE OF ${watchedList} ON ${tableIdent} BEGIN
      DELETE FROM ${indexIdent} WHERE rowid = OLD.rowid;
      INSERT INTO ${indexIdent} (rowid, ${ftsColumnNames}) VALUES (NEW.rowid, ${newValues});
    END`,
    `CREATE TRIGGER IF NOT EXISTS ${quoteIdent(`${index.name}_ad`)} AFTER DELETE ON ${tableIdent} BEGIN
      DELETE FROM ${indexIdent} WHERE rowid = OLD.rowid;
    END`
  ];

  for (const statement of statements) {
    await sql.raw(statement).execute(db);
  }
}

async function dropSqliteFullTextIndex(db: Kysely<unknown>, _table: string, name: string): Promise<void> {
  const statements = [
    `DROP TRIGGER IF EXISTS ${quoteIdent(`${name}_ai`)}`,
    `DROP TRIGGER IF EXISTS ${quoteIdent(`${name}_au`)}`,
    `DROP TRIGGER IF EXISTS ${quoteIdent(`${name}_ad`)}`,
    `DROP TABLE IF EXISTS ${quoteIdent(name)}`
  ];
  for (const statement of statements) {
    await sql.raw(statement).execute(db);
  }
}

export const sqliteCompiler = createSchemaCompiler({
  autoId: { type: 'integer', build: (column) => column.primaryKey().autoIncrement() },
  string: () => 'text',
  text: 'text',
  integer: 'integer',
  bigint: 'bigint',
  boolean: 'integer',
  json: 'text',
  binary: 'blob',
  createFullTextIndex: createSqliteFullTextIndex,
  dropFullTextIndex: dropSqliteFullTextIndex
});

export const sqlitePrimitives: QueryPrimitives = {
  jsonExtract: (column, key) => sql<string | null>`json_extract(${column}, ${`$.${key}`})`,
  substringContains: (column, value) => sql<boolean>`instr(${column}, ${value}) > 0`,
  fullTextMatch(target, query, options) {
    const words = searchWords(query);
    if (!words.length) {
      return null;
    }

    const match = words.map((word, index) => `"${word}"${options?.prefixAll || index === words.length - 1 ? '*' : ''}`).join(' ');
    const rowidRef = target.tableAlias ? sql.ref(`${target.tableAlias}.rowid`) : sql.ref('rowid');

    return sql<boolean>`${rowidRef} IN (SELECT rowid FROM ${sql.id(target.indexName)} WHERE ${sql.id(target.indexName)} MATCH ${match})`;
  },
  insertReturningId
};
