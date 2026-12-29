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

/** The database itself and the data implementations, which are where the queries are. */
const DATABASE_LAYERS = [/^packages\/core\/src\/(?:storage|domains|data\/database)\//, /^packages\/features\/src\/[^/]+\/data\//];

/**
 * The control plane keeps direct access: it stays with the database when the loop moves into a container. Say why when adding one.
 */
const CONTROL_PLANE = [
  // Sessions, pairing codes and the server's own routes.
  /^apps\/server\/src\/(?:state\/|http-server\.ts$)/,
  // Messages and chat changes shared between servers.
  /^packages\/core\/src\/cluster\//,
  // Who runs a chat, the computers, git credentials and what each user may store.
  /^packages\/core\/src\/(?:run-leases|compute-store|git-credentials|blob-quota)\.ts$/,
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

/**
 * Files that still use the database directly. The list may only shrink: a converted file comes off it, and the test fails while it
 * stays on, so the debt cannot hide.
 */
const NOT_YET_CONVERTED: string[] = [
  'packages/core/src/agent/agent-deps.ts',
  'packages/core/src/agent/checkpointer.ts',
  'packages/core/src/artifact-copy.ts',
  'packages/core/src/artifact-reads.ts',
  'packages/core/src/artifact-reconcile.ts',
  'packages/core/src/artifact-rows.ts',
  'packages/core/src/artifacts.ts',
  'packages/core/src/chat-owner.ts',
  'packages/core/src/claim-line.ts',
  'packages/core/src/claims.ts',
  'packages/core/src/comment-follow.ts',
  'packages/core/src/comments.ts',
  'packages/core/src/contrib-host/host.ts',
  'packages/core/src/contrib-host/types.ts',
  'packages/core/src/db.ts',
  'packages/core/src/doc-block-draft.ts',
  'packages/core/src/doc-blocks.ts',
  'packages/core/src/projects.ts',
  'packages/core/src/transcript-store.ts',
  'packages/core/src/usage.ts',
  'packages/feature-api/src/main.ts',
  'packages/features/src/code-review/main.ts',
  'packages/features/src/code-review/server/store.ts',
  'packages/features/src/computer/main.ts',
  'packages/features/src/computer/server/chat-access.ts',
  'packages/features/src/computer/server/feature.ts',
  'packages/features/src/huddle/main.ts',
  'packages/features/src/huddle/server/data.ts',
  'packages/features/src/huddle/server/db-types.ts',
  'packages/features/src/huddle/server/feature.ts',
  'packages/features/src/huddle/server/records.ts',
  'packages/features/src/huddle/server/row-ids.ts',
  'packages/features/src/visuals/main.ts',
  'packages/features/src/visuals/server/store.ts',
  'packages/features/src/worker/main.ts',
  'packages/features/src/worker/server/feature.ts',
  'packages/features/src/worker/server/store.ts'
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
  const unlisted = sourceFiles()
    .filter((file) => !isAllowed(file) && !NOT_YET_CONVERTED.includes(file))
    .map((file) => ({ file, uses: findUses(file) }))
    .filter(({ uses }) => uses.length)
    .map(({ file, uses }) => `${file}: ${uses.join(', ')}`);

  assert.deepEqual(unlisted, []);
});

test('a file that no longer uses the database is taken off the list of those not yet converted', () => {
  const stale = NOT_YET_CONVERTED.filter((file) => isAllowed(file) || !existsSync(join(root, file)) || !findUses(file).length);

  assert.deepEqual(stale, []);
});
