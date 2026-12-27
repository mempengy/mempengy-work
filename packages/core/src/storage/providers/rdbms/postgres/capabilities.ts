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

function pgFtsExpr(entry: FullTextColumnDef): string {
  const ref = quoteIdent(entry.column);
  const base = entry.jsonField ? `coalesce(${ref}::jsonb ->> ${quoteLiteral(entry.jsonField)}, '')` : `coalesce(${ref}, '')`;
  if (!entry.whenIn) {
    return base;
  }

  const values = entry.whenIn.values.map(quoteLiteral).join(', ');

  return `CASE WHEN ${quoteIdent(entry.whenIn.column)} IN (${values}) THEN ${base} ELSE '' END`;
}

async function createPostgresFullTextIndex(db: Kysely<unknown>, table: string, index: FullTextIndexDef): Promise<void> {
  const expr = index.columns.map(normalizeColumn).map(pgFtsExpr).join(` || ' ' || `);
  await sql.raw(`CREATE INDEX IF NOT EXISTS ${quoteIdent(index.name)} ON ${quoteIdent(table)} USING gin (to_tsvector('simple', ${expr}))`).execute(db);
}

async function dropPostgresFullTextIndex(db: Kysely<unknown>, _table: string, name: string): Promise<void> {
  await sql.raw(`DROP INDEX IF EXISTS ${quoteIdent(name)}`).execute(db);
}

export const postgresCompiler = createSchemaCompiler({
  autoId: { type: 'serial', build: (column) => column.primaryKey() },
  string: (length) => sql.raw(`varchar(${length})`),
  text: 'text',
  integer: 'integer',
  bigint: 'bigint',
  boolean: 'integer',
  json: 'text',
  binary: 'bytea',
  createFullTextIndex: createPostgresFullTextIndex,
  dropFullTextIndex: dropPostgresFullTextIndex
});

export const postgresPrimitives: QueryPrimitives = {
  jsonExtract: (column, key) => sql<string | null>`${column}::jsonb ->> ${key}`,
  substringContains: (column, value) => sql<boolean>`strpos(${column}, ${value}) > 0`,
  fullTextMatch(target, query, options) {
    const words = searchWords(query);
    if (!words.length) {
      return null;
    }

    const search = words.map((word, index) => word + (options?.prefixAll || index === words.length - 1 ? ':*' : '')).join(' & ');
    const joined =
      target.columns.length === 1
        ? sql`coalesce(${target.columns[0]}, '')`
        : sql`concat_ws(' ', ${sql.join(target.columns.map((column) => sql`coalesce(${column}, '')`))})`;

    return sql<boolean>`to_tsvector('simple', ${joined}) @@ to_tsquery('simple', ${search})`;
  },
  insertReturningId,
  async syncSequence(tx, table, column) {
    await sql`SELECT setval(pg_get_serial_sequence(${table}, ${column}),
      greatest(coalesce(max(${sql.id(column)}), 0), nextval(pg_get_serial_sequence(${table}, ${column}))))
      FROM ${sql.table(table)}`.execute(tx);
  }
};
