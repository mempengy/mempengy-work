import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

const root = join(import.meta.dirname, '..');

/**
 * The agent loop and the working part of every feature reach kept data only through the operations of `packages/core/src/data` (and of
 * a feature's data half), so the data can be on the other side of a network. These imports tie a file to the database.
 */
const DATABASE_USES = [
  { name: 'Kysely', pattern: /(?:from|import\()\s*'kysely(?:\/[^']*)?'/ },
  { name: 'a core domain', pattern: /(?:from|import\()\s*'(?:@mempengy\/core\/|(?:\.\.?\/)+)domains(?:\/[^']*)?'/ },
  {
    name: 'a database of the storage layer',
    pattern: /import\s+(?:type\s+)?\{[^}]*\b(?:AppDb|DatabaseHandle|FeatureDb|openAppDatabase|openDatabaseHandle|createFeatureDb|insertReturningId)\b[^}]*\}/
  },
  { name: 'the database handle', pattern: /\b(?:AppDb|FeatureDb)\b|\bcontext\s*\.\s*database\b/ }
];

/** The database itself and the data implementations, which are where the queries are, and the facade's door to them. */
const DATABASE_LAYERS = [
  /^packages\/core\/src\/(?:storage|domains|data\/database)\//,
  /^packages\/features\/src\/[^/]+\/data\//,
  /^packages\/feature-api\/src\/data\.ts$/
];

/**
 * The control plane keeps direct access: it stays with the database when the loop moves into a container. Say why when adding one.
 */
const CONTROL_PLANE = [
  // Sessions, pairing codes and the server's own routes.
  /^apps\/server\/src\/(?:state\/|http-server\.ts$)/,
  // Containers' leases, their writes and everything else the control plane answers them from.
  /^packages\/core\/src\/container\/control\//,
  // Messages and chat changes shared between servers.
  /^packages\/core\/src\/cluster\//,
  // Who runs a chat, git hosting and what each user may store.
  /^packages\/core\/src\/(?:run-leases|blob-quota)\.ts$/,
  /^packages\/core\/src\/git-hosting\//,
  // Moving a whole library, which only the side that has it can do.
  /^packages\/core\/src\/transfer\//,
  // The owner rule itself, and what tells whose a chat or a store is.
  /^packages\/core\/src\/(?:ownership|owned-stores|thread-identity|hand-written-queries)\.ts$/,
  // Opening each feature's database and binding it to a user.
  /^packages\/core\/src\/contrib-host\/(?:feature-database|feature-databases|feature-ownership)\.ts$/,
  // Opening the library at start, and the one look over every user's projects that is made then.
  /^packages\/core\/src\/(?:boot\/library|folder-access)\.ts$/,
  // The doctor probes the database it is configured with, and the desktop's end-to-end driver seeds one.
  /^apps\/(?:server\/src\/doctor|desktop\/src\/dev\/e2e)\.ts$/
];

function sourceFiles(): string[] {
  return execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', 'apps', 'packages'], { cwd: root, encoding: 'utf8' })
    .split('\0')
    .filter((file) => /\.tsx?$/.test(file) && !/(^|\/)(dist|out)\//.test(file) && existsSync(join(root, file)));
}

const isAllowed = (file: string): boolean => [...DATABASE_LAYERS, ...CONTROL_PLANE].some((pattern) => pattern.test(file));

function findUses(file: string): string[] {
  // A comment that names the database is not a use of it.
  const source = readFileSync(join(root, file), 'utf8').replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, '');

  return DATABASE_USES.filter(({ pattern }) => pattern.test(source)).map(({ name }) => name);
}

test('only the data implementations and the control plane use the database', () => {
  const files = sourceFiles();
  const unlisted = files
    .filter((file) => !isAllowed(file))
    .map((file) => ({ file, uses: findUses(file) }))
    .filter(({ uses }) => uses.length)
    .map(({ file, uses }) => `${file}: ${uses.join(', ')}`);

  assert.deepEqual(unlisted, []);
});

test('every control-plane database allowlist pattern still matches at least one file', () => {
  const files = sourceFiles();
  const stale = CONTROL_PLANE.filter((pattern) => !files.some((file) => pattern.test(file) && findUses(file).length > 0)).map((pattern) => pattern.source);

  assert.deepEqual(stale, []);
});
