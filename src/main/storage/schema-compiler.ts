import type { ColumnDefinitionBuilder, CreateTableBuilder, Kysely } from 'kysely';
import type { ColumnDef, FullTextIndexDef, IndexDef, TableDef } from './contracts/schema';
import type { MigrationBuilder } from './contracts/migration';
import type { SchemaCompiler } from './contracts/rdbms';

type DataTypeExpression = Parameters<CreateTableBuilder<string>['addColumn']>[1];

export interface ColumnTypeMapper {
  autoId: { type: DataTypeExpression; build: (column: ColumnDefinitionBuilder) => ColumnDefinitionBuilder };
  string: (length: number) => DataTypeExpression;
  text: DataTypeExpression;
  integer: DataTypeExpression;
  bigint: DataTypeExpression;
  boolean: DataTypeExpression;
  json: DataTypeExpression;
  binary: DataTypeExpression;
  /** Some engines (e.g. MySQL) disallow `IF NOT EXISTS` on `CREATE INDEX` or require `ON table` on `DROP INDEX`. */
  dropIndexOnTable?: boolean;
  createFullTextIndex(db: Kysely<unknown>, table: string, index: FullTextIndexDef): Promise<void>;
  dropFullTextIndex(db: Kysely<unknown>, table: string, name: string): Promise<void>;
}

function applyColumn(
  builder: CreateTableBuilder<string> | ReturnType<Kysely<unknown>['schema']['alterTable']>,
  name: string,
  definition: ColumnDef,
  mapper: ColumnTypeMapper
) {
  if (definition.type === 'autoId') {
    return builder.addColumn(name, mapper.autoId.type, (column) => mapper.autoId.build(column));
  }

  let dataType: DataTypeExpression;
  switch (definition.type) {
    case 'string':
      dataType = mapper.string(definition.length ?? 191);
      break;
    case 'text':
      dataType = mapper.text;
      break;
    case 'integer':
      dataType = mapper.integer;
      break;
    case 'bigint':
      dataType = mapper.bigint;
      break;
    case 'boolean':
      dataType = mapper.boolean;
      break;
    case 'json':
      dataType = mapper.json;
      break;
    case 'binary':
      dataType = mapper.binary;
      break;
  }

  const hasConstraints = definition.primaryKey || definition.notNull || definition.default !== undefined || definition.references;
  if (!hasConstraints) {
    return builder.addColumn(name, dataType);
  }

  return builder.addColumn(name, dataType, (column) => {
    let next = column;
    if (definition.primaryKey) {
      next = next.primaryKey();
    }

    if (definition.notNull) {
      next = next.notNull();
    }

    if (definition.default !== undefined) {
      const value = typeof definition.default === 'boolean' ? (definition.default ? 1 : 0) : definition.default;
      next = next.defaultTo(value);
    }

    if (definition.references) {
      next = next.references(`${definition.references.table}.${definition.references.column}`);
      if (definition.references.onDelete) {
        next = next.onDelete(definition.references.onDelete);
      }
    }

    return next;
  });
}

/** Builds a standard `SchemaCompiler` from an RDBMS provider's `ColumnTypeMapper`. */
export function createSchemaCompiler(mapper: ColumnTypeMapper): SchemaCompiler {
  const compiler: SchemaCompiler = {
    createMigrationBuilder(db: Kysely<unknown>): MigrationBuilder {
      return {
        async createTable(name: string, definition: TableDef): Promise<void> {
          let query = db.schema.createTable(name).ifNotExists();
          for (const [columnName, columnDef] of Object.entries(definition.columns)) {
            query = applyColumn(query, columnName, columnDef, mapper) as CreateTableBuilder<string>;
          }

          if (definition.primaryKey?.length) {
            query = query.addPrimaryKeyConstraint(`${name}_pk`, [...definition.primaryKey] as never);
          }

          await query.execute();
        },
        async dropTable(name: string): Promise<void> {
          await db.schema.dropTable(name).ifExists().execute();
        },
        async addColumn(table: string, column: string, definition: ColumnDef): Promise<void> {
          const query = applyColumn(db.schema.alterTable(table), column, definition, mapper);
          await query.execute();
        },
        async dropColumn(table: string, column: string): Promise<void> {
          await db.schema.alterTable(table).dropColumn(column).execute();
        },
        async createIndex(table: string, index: IndexDef): Promise<void> {
          let query = db.schema.createIndex(index.name).ifNotExists().on(table);
          if (index.unique) {
            query = query.unique();
          }

          query = index.columns.length === 1 ? query.column(index.columns[0]) : query.columns([...index.columns]);
          await query.execute();
        },
        async dropIndex(table: string, name: string): Promise<void> {
          let query = db.schema.dropIndex(name).ifExists();
          if (mapper.dropIndexOnTable) {
            query = query.on(table);
          }

          await query.execute();
        },
        async createFullTextIndex(table: string, index: FullTextIndexDef): Promise<void> {
          await mapper.createFullTextIndex(db, table, index);
        },
        async dropFullTextIndex(table: string, name: string): Promise<void> {
          await mapper.dropFullTextIndex(db, table, name);
        }
      };
    },
    createFullTextIndex: (db, table, index) => mapper.createFullTextIndex(db, table, index),
    dropFullTextIndex: (db, table, name) => mapper.dropFullTextIndex(db, table, name)
  };

  return compiler;
}
