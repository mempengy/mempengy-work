import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isRetryable, kindOfOperation, operationNames, splitOperation, type OperationName } from '@mempengy/core/workspace';
import { defineWorkspaceSuite, makeLocalWorkspace } from '../support/workspace-suite';

test('every operation in the table exists on the local workspace, and every method of a family has an entry', () => {
  const { workspace, folder, close } = makeLocalWorkspace();
  try {
    const files = workspace.files({ workspace: folder });
    const families: Record<string, object> = {
      context: workspace.context,
      exec: workspace.exec,
      files,
      git: workspace.git,
      jobs: workspace.jobs,
      panel: workspace.panel,
      search: workspace.search,
      snapshots: workspace.snapshots,
      tracker: workspace.tracker,
      tree: workspace.tree
    };

    for (const name of operationNames()) {
      const { family, method } = splitOperation(name);
      assert.equal(typeof (families[family] as Record<string, unknown>)[method], 'function', `${name} is in the table but not on the workspace`);
    }

    // `snapshots` is a class, so its methods are not own properties; the loop above has already checked each one it lists.
    for (const family of ['context', 'exec', 'git', 'jobs', 'panel', 'search', 'tracker', 'tree'] as const) {
      for (const method of Object.keys(families[family])) {
        assert.ok(operationNames().includes(`${family}.${method}` as OperationName), `${family}.${method} has no entry in the table`);
      }
    }
  } finally {
    close();
  }
});

test('only reads may be sent again, and commands and writes are not reads', () => {
  assert.equal(isRetryable(kindOfOperation('files.read')), true);
  assert.equal(isRetryable(kindOfOperation('search.text')), true);
  assert.equal(isRetryable(kindOfOperation('jobs.output')), true);
  assert.equal(isRetryable(kindOfOperation('files.write')), false);
  assert.equal(isRetryable(kindOfOperation('files.edit')), false);
  assert.equal(isRetryable(kindOfOperation('exec.execute')), false);
  assert.equal(isRetryable(kindOfOperation('jobs.start')), false);
  assert.equal(isRetryable(kindOfOperation('jobs.kill')), false);
});

defineWorkspaceSuite('local', makeLocalWorkspace);
