import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { ColumnDef, FullTextIndexDef, IndexDef, SchemaDef, TableDef } from '@mempengy/core/storage/contracts/schema';

const MIGRATION_FILE = /^(\d{4})_([a-z0-9_]+)\.ts$/;
const SNAPSHOT_FILE = '_snapshot.json';

export type SchemaOperation =
  | { kind: 'createTable'; table: string; def: TableDef }
  | { kind: 'dropTable'; table: string; previous: TableDef }
  | { kind: 'addColumn'; table: string; column: string; def: ColumnDef }
  | { kind: 'dropColumn'; table: string; column: string; previous: ColumnDef }
  | { kind: 'createIndex'; table: string; index: IndexDef }
  | { kind: 'dropIndex'; table: string; index: IndexDef }
  | { kind: 'createFullTextIndex'; table: string; index: FullTextIndexDef }
  | { kind: 'dropFullTextIndex'; table: string; index: FullTextIndexDef };

export interface MigrationTargetInfo {
  id: string;
  schemaPath: string;
  migrationsDir: string;
  importPath: string;
}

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

/** Resolves the schema file, migrations directory, and contract import path for a domain (`domain:<id>`) or contrib feature (`<id>`). */
export function targetPaths(repoRoot: string, target: string): MigrationTargetInfo {
  if (target.startsWith('domain:')) {
    const domainId = target.slice('domain:'.length);
    if (!/^[a-z0-9-]+$/.test(domainId)) {
      throw new Error(`Invalid domain name "${domainId}".`);
    }

    const domainDir = join(repoRoot, 'packages/core/src/domains', domainId);
    if (!existsSync(domainDir)) {
      throw new Error(`Domain folder not found: packages/core/src/domains/${domainId}`);
    }

    const migrationsDir = join(domainDir, 'migrations');
    const storagePath = relative(migrationsDir, join(repoRoot, 'packages/core/src/storage')).replaceAll('\\', '/');

    return {
      id: target,
      schemaPath: join(domainDir, 'schema.ts'),
      migrationsDir,
      importPath: storagePath
    };
  }

  if (!/^[a-z0-9-]+$/.test(target)) {
    throw new Error(`Invalid feature name "${target}". Use "domain:<name>" or a contrib feature id (lowercase letters, digits, hyphens).`);
  }

  const featureDir = join(repoRoot, 'packages/features/src', target);
  if (!existsSync(featureDir)) {
    throw new Error(`Feature folder not found: packages/features/src/${target}`);
  }

  const migrationsDir = join(featureDir, 'server/migrations');
  // A feature reaches the engine through the facade package, by its package name rather than a relative path.
  const featureApiPath = '@mempengy/feature-api/main';

  return {
    id: target,
    schemaPath: join(featureDir, 'server/schema.ts'),
    migrationsDir,
    importPath: featureApiPath
  };
}

/** Discovers all schema targets uniformly across `packages/core/src/domains/*` and `packages/features/src/*`. */
export function discoverSchemaTargets(repoRoot: string): string[] {
  const targets: string[] = [];

  const domainsDir = join(repoRoot, 'packages/core/src/domains');
  if (existsSync(domainsDir)) {
    for (const entry of readdirSync(domainsDir, { withFileTypes: true }).sort((left, right) => left.name.localeCompare(right.name))) {
      if (entry.isDirectory() && existsSync(join(domainsDir, entry.name, 'schema.ts'))) {
        targets.push(`domain:${entry.name}`);
      }
    }
  }

  const contribDir = join(repoRoot, 'packages/features/src');
  if (existsSync(contribDir)) {
    for (const entry of readdirSync(contribDir, { withFileTypes: true }).sort((left, right) => left.name.localeCompare(right.name))) {
      if (entry.isDirectory() && existsSync(join(contribDir, entry.name, 'server/schema.ts'))) {
        targets.push(entry.name);
      }
    }
  }

  return targets;
}

/** Computes the ordered list of DB-agnostic schema operations needed to move from `previous` to `next`. */
export function diffSchemas(previous: SchemaDef, next: SchemaDef): SchemaOperation[] {
  const ops: SchemaOperation[] = [];
  const prevTables = previous.tables;
  const nextTables = next.tables;

  // 1. New tables (with their indexes and full-text indexes)
  for (const [table, def] of Object.entries(nextTables)) {
    if (!(table in prevTables)) {
      ops.push({ kind: 'createTable', table, def });
      for (const index of def.indexes ?? []) {
        ops.push({ kind: 'createIndex', table, index });
      }

      for (const ftIndex of def.fullTextIndexes ?? []) {
        ops.push({ kind: 'createFullTextIndex', table, index: ftIndex });
      }
    }
  }

  // 2. Modified tables (added/dropped columns, indexes, and full-text indexes)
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

    const prevFullText = new Map((prevDef.fullTextIndexes ?? []).map((index) => [index.name, index]));
    const nextFullText = new Map((nextDef.fullTextIndexes ?? []).map((index) => [index.name, index]));

    for (const [name, prevIndex] of prevFullText) {
      const nextIndex = nextFullText.get(name);
      if (!nextIndex || JSON.stringify(nextIndex) !== JSON.stringify(prevIndex)) {
        ops.push({ kind: 'dropFullTextIndex', table, index: prevIndex });
      }
    }

    for (const [name, nextIndex] of nextFullText) {
      const prevIndex = prevFullText.get(name);
      if (!prevIndex || JSON.stringify(nextIndex) !== JSON.stringify(prevIndex)) {
        ops.push({ kind: 'createFullTextIndex', table, index: nextIndex });
      }
    }
  }

  // 3. Dropped tables
  for (const [table, prevDef] of Object.entries(prevTables)) {
    if (!(table in nextTables)) {
      for (const ftIndex of prevDef.fullTextIndexes ?? []) {
        ops.push({ kind: 'dropFullTextIndex', table, index: ftIndex });
      }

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

  const nonIndexOps = ops.filter(
    (op) => op.kind !== 'createIndex' && op.kind !== 'dropIndex' && op.kind !== 'createFullTextIndex' && op.kind !== 'dropFullTextIndex'
  );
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
    if (only.kind === 'createIndex' || only.kind === 'createFullTextIndex') {
      return slugifyMigrationName(`add_index_${only.index.name}`);
    }

    if (only.kind === 'dropIndex' || only.kind === 'dropFullTextIndex') {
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

function stripIndexes(def: TableDef): TableDef {
  return {
    columns: def.columns,
    ...(def.primaryKey?.length ? { primaryKey: def.primaryKey } : {})
  };
}

function renderUpStep(op: SchemaOperation): string {
  switch (op.kind) {
    case 'createTable':
      return `  await migration.createTable(${JSON.stringify(op.table)}, ${JSON.stringify(stripIndexes(op.def), null, 2).replace(/\n/g, '\n  ')});`;
    case 'dropTable':
      return `  await migration.dropTable(${JSON.stringify(op.table)});`;
    case 'addColumn':
      return `  await migration.addColumn(${JSON.stringify(op.table)}, ${JSON.stringify(op.column)}, ${JSON.stringify(op.def)});`;
    case 'dropColumn':
      return `  await migration.dropColumn(${JSON.stringify(op.table)}, ${JSON.stringify(op.column)});`;
    case 'createIndex':
      return `  await migration.createIndex(${JSON.stringify(op.table)}, ${JSON.stringify(op.index)});`;
    case 'dropIndex':
      return `  await migration.dropIndex(${JSON.stringify(op.table)}, ${JSON.stringify(op.index.name)});`;
    case 'createFullTextIndex':
      return `  await migration.createFullTextIndex(${JSON.stringify(op.table)}, ${JSON.stringify(op.index)});`;
    case 'dropFullTextIndex':
      return `  await migration.dropFullTextIndex(${JSON.stringify(op.table)}, ${JSON.stringify(op.index.name)});`;
  }
}

function renderDownStep(op: SchemaOperation): string | null {
  switch (op.kind) {
    case 'createTable':
      return `  await migration.dropTable(${JSON.stringify(op.table)});`;
    case 'addColumn':
      return `  await migration.dropColumn(${JSON.stringify(op.table)}, ${JSON.stringify(op.column)});`;
    case 'createIndex':
      return `  await migration.dropIndex(${JSON.stringify(op.table)}, ${JSON.stringify(op.index.name)});`;
    case 'createFullTextIndex':
      return `  await migration.dropFullTextIndex(${JSON.stringify(op.table)}, ${JSON.stringify(op.index.name)});`;
    default:
      return null;
  }
}

function renderMigrationFile(importPath: string, name: string, ops: readonly SchemaOperation[]): string {
  const upSteps = ops.map(renderUpStep).join('\n');
  const downSteps = [...ops]
    .reverse()
    .map(renderDownStep)
    .filter((line): line is string => line !== null);

  const downBlock =
    downSteps.length > 0
      ? `
export async function down(migration: MigrationBuilder): Promise<void> {
${downSteps.join('\n')}
}
`
      : '';

  return `// Auto-generated by tools/scripts/make-migration.ts — migration ${name}
import type { MigrationBuilder } from '${importPath}';

export async function up(migration: MigrationBuilder): Promise<void> {
${upSteps}
}
${downBlock}`;
}

function renderEmptyMigrationFile(importPath: string, name: string): string {
  return `import type { MigrationBuilder } from '${importPath}';

/** Custom migration: ${name} */
export async function up(_migration: MigrationBuilder): Promise<void> {
  // Add DB-agnostic migration steps here.
}
`;
}

export function rebuildIndexBarrel(dir: string, importPath: string): string {
  const files = readdirSync(dir)
    .filter((file) => MIGRATION_FILE.test(file))
    .sort();

  const moduleImports = files.map((file) => {
    const stem = file.replace(/\.ts$/, '');

    return `import * as m_${stem} from './${stem}';`;
  });

  const entries = files.map((file) => {
    const stem = file.replace(/\.ts$/, '');

    return `  '${stem}': m_${stem}`;
  });

  return `// Auto-generated by tools/scripts/make-migration.ts — do not edit manually.
import type { NamedMigrations } from '${importPath}';
${moduleImports.join('\n')}

export const migrations: NamedMigrations = {
${entries.join(',\n')}
};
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

/** Runs Django-style schema diff & DB-agnostic migration generation for a single target (`domain:<id>` or `<contrib-id>`). */
export async function makeMigrationForTarget(repoRoot: string, target: string, options: MakeMigrationOptions = {}): Promise<MakeMigrationOutcome> {
  const { schemaPath, migrationsDir, importPath } = targetPaths(repoRoot, target);

  if (options.empty) {
    if (!options.name) {
      throw new Error('Provide a migration name when using --empty (e.g. --empty huddle custom_backfill).');
    }

    mkdirSync(migrationsDir, { recursive: true });
    const seq = nextSequenceNumber(migrationsDir);
    const name = `${seq}_${slugifyMigrationName(options.name)}`;
    const filePath = join(migrationsDir, `${name}.ts`);
    const indexPath = join(migrationsDir, 'index.ts');
    writeFileSync(filePath, renderEmptyMigrationFile(importPath, name), 'utf8');
    writeFileSync(indexPath, rebuildIndexBarrel(migrationsDir, importPath), 'utf8');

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
    writeFileSync(filePath, renderMigrationFile(importPath, name, operations), 'utf8');
    writeFileSync(join(migrationsDir, SNAPSHOT_FILE), `${JSON.stringify(nextSchema, null, 2)}\n`, 'utf8');
    writeFileSync(indexPath, rebuildIndexBarrel(migrationsDir, importPath), 'utf8');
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

  const repoRoot = resolve(fileURLToPath(new URL('../..', import.meta.url)));

  if (empty) {
    const [target, ...rest] = positional;
    if (!target || (!customName && rest.length === 0)) {
      console.error('Usage: npm run make:migration -- --empty <domain:id|feature-id> <name>');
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
