import { sql } from 'kysely';
import type { QueryPrimitives } from '../../../contracts/rdbms';
import { insertReturningId, searchWords } from '../../../helpers';
import { createSchemaCompiler } from '../../../schema-compiler';

export const mysqlCompiler = createSchemaCompiler({
  autoId: { type: 'integer', build: (column) => column.primaryKey().autoIncrement() },
  string: (length) => sql.raw(`varchar(${length})`),
  text: 'text',
  integer: 'integer',
  bigint: 'bigint',
  boolean: 'integer',
  json: 'text',
  binary: sql.raw('longblob'),
  dropIndexOnTable: true,
  createFullTextIndex: async () => undefined,
  dropFullTextIndex: async () => undefined
});

export const mysqlPrimitives: QueryPrimitives = {
  jsonExtract: (column, key) => sql<string | null>`json_unquote(json_extract(${column}, ${`$.${key}`}))`,
  substringContains: (column, value) => sql<boolean>`locate(${value}, ${column}) > 0`,
  fullTextMatch(target, query, options) {
    const words = searchWords(query);
    if (!words.length) {
      return null;
    }

    const joined =
      target.columns.length === 1
        ? sql`coalesce(${target.columns[0]}, '')`
        : sql`concat_ws(' ', ${sql.join(target.columns.map((column) => sql`coalesce(${column}, '')`))})`;

    return sql<boolean>`(${sql.join(
      words.map((word, index) => {
        const suffix = options?.prefixAll || index === words.length - 1 ? '' : '([^[:alnum:]]|$)';

        return sql`regexp_like(${joined}, ${`(^|[^[:alnum:]])${word}${suffix}`}, 'i')`;
      }),
      sql` AND `
    )})`;
  },
  insertReturningId
};
