import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { ColumnDef, IndexDef, SchemaDef, TableDef } from '../src/main/persistence/schema-dsl';

const MIGRATION_FILE = /^(\d{4})_([a-z0-9_]+)\.ts$/;
const SNAPSHOT_FILE = '_snapshot.json';

export type SchemaOperation =
  | { kind: 'createTable'; table: string; def: TableDef }
  | { kind: 'dropTable'; table: string; previous: TableDef }
  | { kind: 'addColumn'; table: string; column: string; def: ColumnDef }
  | { kind: 'dropColumn'; table: string; column: string; previous: ColumnDef }
  | { kind: 'createIndex'; table: string; index: IndexDef }
  | { kind: 'dropIndex'; table: string; index: IndexDef };

/** Converts a free-form migration name into a safe snake_case slug. */
export function slugifyMigrationName(raw: string): string {
  const slug = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  if (!slug) {
    throw new Error(`Invalid migration name "${raw}". Provide letters or numbers (e.g. "add_status_index").`);
  }

  return slug;
}

/** Resolves the schema file and migrations directory for `'core'` or a `contrib/<feature>` folder. */
export function targetPaths(repoRoot: string, target: string): { schemaPath: string; migrationsDir: string; isCore: boolean } {
  if (target === 'core') {
    return {
      schemaPath: join(repoRoot, 'src/main/persistence/schema-def.ts'),
      migrationsDir: join(repoRoot, 'src/main/persistence/migrations'),
      isCore: true
    };
  }

  if (!/^[a-z0-9-]+$/.test(target)) {
    throw new Error(`Invalid feature name "${target}". Use "core" or a contrib feature id (lowercase letters, digits, hyphens).`);
  }

  const featureDir = join(repoRoot, 'contrib', target);
  if (!existsSync(featureDir)) {
    throw new Error(`Feature folder not found: contrib/${target}`);
  }

  return {
    schemaPath: join(featureDir, 'server/schema.ts'),
    migrationsDir: join(featureDir, 'server/migrations'),
    isCore: false
  };
}

/** Discovers all targets that define a declarative schema (`core` + any `contrib/<feature>/server/schema.ts`). */
export function discoverSchemaTargets(repoRoot: string): string[] {
  const targets: string[] = [];
  if (existsSync(join(repoRoot, 'src/main/persistence/schema-def.ts'))) {
    targets.push('core');
  }

  const contribDir = join(repoRoot, 'contrib');
  if (existsSync(contribDir)) {
    for (const entry of readdirSync(contribDir, { withFileTypes: true }).sort((left, right) => left.name.localeCompare(right.name))) {
      if (entry.isDirectory() && existsSync(join(contribDir, entry.name, 'server/schema.ts'))) {
        targets.push(entry.name);
      }
    }
  }

  return targets;
}

/** Computes the ordered list of schema operations needed to move from `previous` to `next`. */
export function diffSchemas(previous: SchemaDef, next: SchemaDef): SchemaOperation[] {
  const ops: SchemaOperation[] = [];
  const prevTables = previous.tables;
  const nextTables = next.tables;

  // 1. New tables (with their indexes)
  for (const [table, def] of Object.entries(nextTables)) {
    if (!(table in prevTables)) {
      ops.push({ kind: 'createTable', table, def });
      for (const index of def.indexes ?? []) {
        ops.push({ kind: 'createIndex', table, index });
      }
    }
  }

  // 2. Modified tables (added/dropped columns and indexes)
  for (const [table, nextDef] of Object.entries(nextTables)) {
    const prevDef = prevTables[table];
    if (!prevDef) {
      continue;
    }

    for (const [column, def] of Object.entries(nextDef.columns)) {
      if (!(column in prevDef.columns)) {
        ops.push({ kind: 'addColumn', table, column, def });
      }
    }

    for (const [column, prevCol] of Object.entries(prevDef.columns)) {
      if (!(column in nextDef.columns)) {
        ops.push({ kind: 'dropColumn', table, column, previous: prevCol });
      }
    }

    const prevIndexes = new Map((prevDef.indexes ?? []).map((index) => [index.name, index]));
    const nextIndexes = new Map((nextDef.indexes ?? []).map((index) => [index.name, index]));

    for (const [name, prevIndex] of prevIndexes) {
      const nextIndex = nextIndexes.get(name);
      if (!nextIndex || JSON.stringify(nextIndex) !== JSON.stringify(prevIndex)) {
        ops.push({ kind: 'dropIndex', table, index: prevIndex });
      }
    }

    for (const [name, nextIndex] of nextIndexes) {
      const prevIndex = prevIndexes.get(name);
      if (!prevIndex || JSON.stringify(nextIndex) !== JSON.stringify(prevIndex)) {
        ops.push({ kind: 'createIndex', table, index: nextIndex });
      }
    }
  }

  // 3. Dropped tables
  for (const [table, prevDef] of Object.entries(prevTables)) {
    if (!(table in nextTables)) {
      ops.push({ kind: 'dropTable', table, previous: prevDef });
    }
  }

  return ops;
}

/** Suggests a Django-style migration name from the diff operations. */
export function inferMigrationName(previous: SchemaDef, ops: readonly SchemaOperation[]): string {
  if (Object.keys(previous.tables).length === 0) {
    return 'initial';
  }

  const nonIndexOps = ops.filter((op) => op.kind !== 'createIndex' && op.kind !== 'dropIndex');
  if (nonIndexOps.length === 1) {
    const only = nonIndexOps[0];
    if (only.kind === 'createTable') {
      return slugifyMigrationName(`create_${only.table}`);
    }

    if (only.kind === 'dropTable') {
      return slugifyMigrationName(`drop_${only.table}`);
    }

    if (only.kind === 'addColumn') {
      return slugifyMigrationName(`add_${only.column}_to_${only.table}`);
    }

    if (only.kind === 'dropColumn') {
      return slugifyMigrationName(`remove_${only.column}_from_${only.table}`);
    }
  }

  if (ops.length === 1) {
    const only = ops[0];
    if (only.kind === 'createIndex') {
      return slugifyMigrationName(`add_index_${only.index.name}`);
    }

    if (only.kind === 'dropIndex') {
      return slugifyMigrationName(`drop_index_${only.index.name}`);
    }
  }

  return 'auto';
}

function nextSequenceNumber(dir: string): string {
  if (!existsSync(dir)) {
    return '0001';
  }

  let max = 0;
  for (const file of readdirSync(dir)) {
    const match = MIGRATION_FILE.exec(file);
    if (match) {
      max = Math.max(max, Number(match[1]));
    }
  }

  return String(max + 1).padStart(4, '0');
}

function renderColumnCall(column: string, def: ColumnDef): string {
  if (def.type === 'autoId') {
    return `.addColumn(${JSON.stringify(column)}, idColumn.type, (col) => idColumn.build(col))`;
  }

  const typeExpr = def.type === 'binary' ? 'binaryType' : JSON.stringify(def.type);
  const chain: string[] = [];
  if (def.primaryKey) {
    chain.push('primaryKey()');
  }

  if (def.notNull) {
    chain.push('notNull()');
  }

  if (def.default !== undefined) {
    chain.push(`defaultTo(${JSON.stringify(def.default)})`);
  }

  if (def.references) {
    chain.push(`references(${JSON.stringify(`${def.references.table}.${def.references.column}`)})`);
    if (def.references.onDelete) {
      chain.push(`onDelete(${JSON.stringify(def.references.onDelete)})`);
    }
  }

  if (chain.length === 0) {
    return `.addColumn(${JSON.stringify(column)}, ${typeExpr})`;
  }

  return `.addColumn(${JSON.stringify(column)}, ${typeExpr}, (col) => col.${chain.join('.')})`;
}

function renderOperation(op: SchemaOperation): string {
  switch (op.kind) {
    case 'createTable': {
      const lines = [`    db.schema`, `      .createTable(${JSON.stringify(op.table)})`, `      .ifNotExists()`];
      for (const [column, def] of Object.entries(op.def.columns)) {
        lines.push(`      ${renderColumnCall(column, def)}`);
      }

      if (op.def.primaryKey?.length) {
        lines.push(`      .addPrimaryKeyConstraint(${JSON.stringify(`${op.table}_pk`)}, ${JSON.stringify(op.def.primaryKey)})`);
      }

      return lines.join('\n');
    }

    case 'dropTable':
      return `    db.schema.dropTable(${JSON.stringify(op.table)}).ifExists()`;

    case 'addColumn':
      return `    db.schema.alterTable(${JSON.stringify(op.table)})${renderColumnCall(op.column, op.def)}`;

    case 'dropColumn':
      return `    db.schema.alterTable(${JSON.stringify(op.table)}).dropColumn(${JSON.stringify(op.column)})`;

    case 'createIndex': {
      const uniquePart = op.index.unique ? '.unique()' : '';
      const colsPart =
        op.index.columns.length === 1
          ? `.column(${JSON.stringify(op.index.columns[0])})`
          : `.columns(${JSON.stringify(op.index.columns)})`;

      return `    db.schema.createIndex(${JSON.stringify(op.index.name)}).ifNotExists()${uniquePart}.on(${JSON.stringify(op.table)})${colsPart}`;
    }

    case 'dropIndex':
      return `    db.schema.dropIndex(${JSON.stringify(op.index.name)}).ifExists()`;
  }
}

function renderDownOperation(op: SchemaOperation): string | null {
  switch (op.kind) {
    case 'createTable':
      return `    db.schema.dropTable(${JSON.stringify(op.table)}).ifExists()`;
    case 'addColumn':
      return `    db.schema.alterTable(${JSON.stringify(op.table)}).dropColumn(${JSON.stringify(op.column)})`;
    case 'createIndex':
      return `    db.schema.dropIndex(${JSON.stringify(op.index.name)}).ifExists()`;
    default:
      return null;
  }
}

function renderMigrationFile(isCore: boolean, name: string, ops: readonly SchemaOperation[]): string {
  const usesAutoId = ops.some(
    (op) =>
      (op.kind === 'createTable' && Object.values(op.def.columns).some((column) => column.type === 'autoId')) ||
      (op.kind === 'addColumn' && op.def.type === 'autoId')
  );
  const usesBinary = ops.some(
    (op) =>
      (op.kind === 'createTable' && Object.values(op.def.columns).some((column) => column.type === 'binary')) ||
      (op.kind === 'addColumn' && op.def.type === 'binary')
  );

  const helperImports: string[] = [];
  if (usesAutoId) {
    helperImports.push('autoIdColumn');
  }

  if (usesBinary) {
    helperImports.push('binaryColumnType');
  }

  const imports: string[] = [`import type { Compilable, Kysely } from 'kysely';`];
  if (isCore) {
    imports.push(`import type { SqlDialect } from '../database';`);
    if (helperImports.length > 0) {
      imports.push(`import { ${helperImports.join(', ')} } from '../migrator';`);
    }
  } else {
    const specifiers = [...helperImports, 'type SqlDialect'];
    imports.push(`import { ${specifiers.join(', ')} } from '../../../../src/feature-api/main';`);
  }

  const dialectParam = usesAutoId || usesBinary ? 'dialect: SqlDialect' : '_dialect: SqlDialect';
  const setupLines: string[] = [];
  if (usesAutoId) {
    setupLines.push('  const idColumn = autoIdColumn(dialect);');
  }

  if (usesBinary) {
    setupLines.push('  const binaryType = binaryColumnType(dialect);');
  }

  const upBodies = ops.map(renderOperation).join(',\n\n');
  const downBodies = [...ops]
    .reverse()
    .map(renderDownOperation)
    .filter((line): line is string => line !== null);

  const downBlock =
    downBodies.length > 0
      ? `
export function down(_dialect: SqlDialect) {
  return async (db: Kysely<unknown>): Promise<void> => {
    const steps: Compilable<unknown>[] = [
${downBodies.join(',\n')}
    ];
    for (const step of steps) {
      await (step as unknown as { execute(): Promise<unknown> }).execute();
    }
  };
}
`
      : '';

  return `// Auto-generated by scripts/make-migration.ts — migration ${name}
${imports.join('\n')}

export function builders(db: Kysely<unknown>, ${dialectParam}): Compilable<unknown>[] {
${setupLines.length ? `${setupLines.join('\n')}\n\n` : ''}  return [
${upBodies}
  ];
}

export function up(dialect: SqlDialect) {
  return async (db: Kysely<unknown>): Promise<void> => {
    for (const step of builders(db, dialect)) {
      await (step as unknown as { execute(): Promise<unknown> }).execute();
    }
  };
}
${downBlock}`;
}

function renderEmptyMigrationFile(isCore: boolean, name: string): string {
  const dialectImport = isCore
    ? `import type { SqlDialect } from '../database';`
    : `import type { SqlDialect } from '../../../../src/feature-api/main';`;

  return `import type { Compilable, Kysely } from 'kysely';
${dialectImport}

/** Custom migration: ${name} */
export function builders(_db: Kysely<unknown>, _dialect: SqlDialect): Compilable<unknown>[] {
  return [];
}

export function up(dialect: SqlDialect) {
  return async (db: Kysely<unknown>): Promise<void> => {
    for (const step of builders(db, dialect)) {
      await (step as unknown as { execute(): Promise<unknown> }).execute();
    }
  };
}
`;
}

export function rebuildIndexBarrel(dir: string, isCore: boolean): string {
  const files = readdirSync(dir)
    .filter((file) => MIGRATION_FILE.test(file))
    .sort();

  const headerImports = isCore
    ? `import type { SqlDialect } from '../database';\nimport type { MigrationMap } from '../migrator';\nimport { compileMigrationModulesToSqlite, type MigrationModule } from '../schema-dsl';`
    : `import { compileMigrationModulesToSqlite, type MigrationModule, type SqlDialect } from '../../../../src/feature-api/main';`;

  const moduleImports = files.map((file) => {
    const stem = file.replace(/\.ts$/, '');

    return `import * as m_${stem} from './${stem}';`;
  });

  const entries = files.map((file) => {
    const stem = file.replace(/\.ts$/, '');

    return `  '${stem}': { up: m_${stem}.up(dialect) }`;
  });

  const moduleList = files.map((file) => `  m_${file.replace(/\.ts$/, '')}`).join(',\n');
  const returnType = isCore ? ': MigrationMap' : '';

  return `// Auto-generated by scripts/make-migration.ts — do not edit manually.
${headerImports}
${moduleImports.join('\n')}

export const migrationModules: readonly MigrationModule[] = [
${moduleList}
];

export function buildMigrations(dialect: SqlDialect)${returnType} {
  return {
${entries.join(',\n')}
  };
}

export const migrations = buildMigrations('sqlite');

/** Compiled SQLite DDL statements derived from all migrations via Kysely's \`SqliteQueryCompiler\`. */
export const compiledSqliteSteps = (): readonly string[] => compileMigrationModulesToSqlite(migrationModules);
`;
}

export interface MakeMigrationOptions {
  name?: string;
  checkOnly?: boolean;
  empty?: boolean;
}

export interface MakeMigrationOutcome {
  target: string;
  changed: boolean;
  name?: string;
  filePath?: string;
  indexPath?: string;
  operations: SchemaOperation[];
}

function readSnapshot(dir: string): SchemaDef {
  const snapshotPath = join(dir, SNAPSHOT_FILE);
  if (!existsSync(snapshotPath)) {
    return { tables: {} };
  }

  return JSON.parse(readFileSync(snapshotPath, 'utf8')) as SchemaDef;
}

/** Runs Django-style schema diff & migration generation for a single target (`core` or `contrib/<feature>`). */
export async function makeMigrationForTarget(
  repoRoot: string,
  target: string,
  options: MakeMigrationOptions = {}
): Promise<MakeMigrationOutcome> {
  const { schemaPath, migrationsDir, isCore } = targetPaths(repoRoot, target);

  if (options.empty) {
    if (!options.name) {
      throw new Error('Provide a migration name when using --empty (e.g. --empty huddle custom_backfill).');
    }

    mkdirSync(migrationsDir, { recursive: true });
    const seq = nextSequenceNumber(migrationsDir);
    const name = `${seq}_${slugifyMigrationName(options.name)}`;
    const filePath = join(migrationsDir, `${name}.ts`);
    const indexPath = join(migrationsDir, 'index.ts');
    writeFileSync(filePath, renderEmptyMigrationFile(isCore, name), 'utf8');
    writeFileSync(indexPath, rebuildIndexBarrel(migrationsDir, isCore), 'utf8');

    return { target, changed: true, name, filePath, indexPath, operations: [] };
  }

  if (!existsSync(schemaPath)) {
    throw new Error(`No declarative schema found at ${schemaPath}`);
  }

  const imported = (await import(`${pathToFileURL(schemaPath).href}?t=${Date.now()}`)) as { schema?: SchemaDef; default?: SchemaDef };
  const nextSchema = imported.schema ?? imported.default;
  if (!nextSchema || typeof nextSchema.tables !== 'object') {
    throw new Error(`${schemaPath} must export \`schema\` (created via \`defineSchema(...)\`).`);
  }

  const previousSchema = readSnapshot(migrationsDir);
  const operations = diffSchemas(previousSchema, nextSchema);
  if (operations.length === 0) {
    return { target, changed: false, operations: [] };
  }

  const slug = options.name ? slugifyMigrationName(options.name) : inferMigrationName(previousSchema, operations);
  const seq = nextSequenceNumber(migrationsDir);
  const name = `${seq}_${slug}`;
  const filePath = join(migrationsDir, `${name}.ts`);
  const indexPath = join(migrationsDir, 'index.ts');

  if (!options.checkOnly) {
    mkdirSync(migrationsDir, { recursive: true });
    writeFileSync(filePath, renderMigrationFile(isCore, name, operations), 'utf8');
    writeFileSync(join(migrationsDir, SNAPSHOT_FILE), `${JSON.stringify(nextSchema, null, 2)}\n`, 'utf8');
    writeFileSync(indexPath, rebuildIndexBarrel(migrationsDir, isCore), 'utf8');
  }

  return { target, changed: true, name, filePath, indexPath, operations };
}

async function main() {
  const args = process.argv.slice(2);
  let checkOnly = false;
  let empty = false;
  let customName: string | undefined;
  const positional: string[] = [];

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--check') {
      checkOnly = true;
    } else if (arg === '--empty') {
      empty = true;
    } else if (arg === '--name') {
      customName = args[++i];
    } else {
      positional.push(arg);
    }
  }

  const repoRoot = resolve(fileURLToPath(new URL('..', import.meta.url)));

  if (empty) {
    const [target, ...rest] = positional;
    if (!target || (!customName && rest.length === 0)) {
      console.error('Usage: npm run make:migration -- --empty <core|feature-id> <name>');
      process.exit(1);
    }

    const result = await makeMigrationForTarget(repoRoot, target, { empty: true, name: customName ?? rest.join('_') });
    console.log(`[${result.target}] Created empty migration: ${result.filePath}`);
    console.log(`[${result.target}] Updated barrel:          ${result.indexPath}`);

    return;
  }

  const targets = positional.length > 0 ? [positional[0]] : discoverSchemaTargets(repoRoot);
  if (positional.length > 1 && !customName) {
    customName = positional.slice(1).join('_');
  }

  if (targets.length === 0) {
    console.log('No schema definitions found.');

    return;
  }

  let anyChanges = false;
  for (const target of targets) {
    const outcome = await makeMigrationForTarget(repoRoot, target, { name: customName, checkOnly });
    if (!outcome.changed) {
      console.log(`[${target}] No changes detected.`);
      continue;
    }

    anyChanges = true;
    if (checkOnly) {
      console.error(`[${target}] Unmigrated schema changes detected (${outcome.operations.length} operation(s) → would create ${outcome.name}.ts).`);
    } else {
      console.log(`[${target}] Created ${outcome.filePath} (${outcome.operations.length} operation(s))`);
      console.log(`[${target}] Updated ${outcome.indexPath}`);
    }
  }

  if (checkOnly && anyChanges) {
    process.exit(1);
  }
}

const isEntry = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isEntry) {
  void main();
}
