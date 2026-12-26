import {
  DataTypeNode,
  DefaultValueNode,
  ForeignKeyConstraintNode,
  type CreateTableNode,
  MysqlDialect,
  MysqlQueryCompiler,
  ParensNode,
  sql,
  type ColumnDefinitionNode,
  type CreateIndexNode,
  type InsertQueryNode,
  type OnConflictNode
} from 'kysely';
import type { SqlDialect } from './database';

export const mysqlSchema: SqlDialect = {
  autoId: { type: 'integer', build: (column) => column.primaryKey().autoIncrement() },
  binary: sql.raw('longblob'),
  searchIndexes: []
};

// Identifier and indexed columns must fit the InnoDB index size limit.
const indexed = new Set(['id', 'thread', 'ns', 'feature', 'owner_id', 'recipient', 'status', 'actor', 'part', 'key', 'position']);

class MysqlCompiler extends MysqlQueryCompiler {
  protected override visitCreateTable(node: CreateTableNode) {
    // InnoDB ignores inline REFERENCES, so use table-level foreign keys.
    const constraints = [...(node.constraints ?? [])];
    const columns = node.columns.map((column) => {
      if (!column.references) {
        return column;
      }
      const { references } = column;
      constraints.push({ ...ForeignKeyConstraintNode.create([column.column], references.table, references.columns), references });

      return { ...column, references: undefined };
    });
    super.visitCreateTable({ ...node, columns, constraints });
  }

  protected override visitColumnDefinition(node: ColumnDefinitionNode) {
    if (!DataTypeNode.is(node.dataType) || node.dataType.dataType !== 'text') {
      return super.visitColumnDefinition(node);
    }

    const name = node.column.column.name;
    if (node.primaryKey || node.references || name.endsWith('_id') || indexed.has(name) || name === 'file_path') {
      return super.visitColumnDefinition({ ...node, dataType: DataTypeNode.create(name === 'file_path' ? 'varchar(512)' : 'varchar(191)') });
    }

    // MySQL requires a parenthesized expression for a text default.
    const defaultTo = node.defaultTo && DefaultValueNode.create(ParensNode.create(node.defaultTo.defaultValue));
    super.visitColumnDefinition({ ...node, dataType: sql.raw('longtext').toOperationNode(), defaultTo });
  }

  protected override visitCreateIndex(node: CreateIndexNode) {
    super.visitCreateIndex({ ...node, ifNotExists: false });
  }

  protected override visitInsertQuery(node: InsertQueryNode) {
    if (!node.onConflict?.doNothing) {
      return super.visitInsertQuery(node);
    }

    const key = node.onConflict.columns?.[0] ?? node.columns?.[0];
    if (!key) {
      throw new Error('A conflict-safe insert needs a column.');
    }

    // A no-op update preserves constraint errors that INSERT IGNORE would suppress.
    super.visitInsertQuery({ ...node, onConflict: undefined });
    this.append(' on duplicate key update ');
    this.visitNode(key);
    this.append(' = ');
    this.visitNode(key);
  }

  protected override visitOnConflict(node: OnConflictNode) {
    if (!node.updates || node.updateWhere || node.indexWhere) {
      throw new Error('Unsupported conflict clause.');
    }

    this.append('on duplicate key update ');
    this.compileList(node.updates);
  }
}

export class AppMysqlDialect extends MysqlDialect {
  override createQueryCompiler() {
    return new MysqlCompiler();
  }
}
