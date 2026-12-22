import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { applyPendingClear, dataSizes, scheduleClear } from '../../src/main/stored-data';
import { appPaths } from '../../src/main/paths';

test('a scheduled clear empties chats and workspaces, and keeps settings, memory and the workspaces folder', () => {
  const root = mkdtempSync(join(tmpdir(), 'clear-'));
  const paths = appPaths(join(root, 'app'), join(root, 'cache'));
  const attachment = join(paths.history, 'attachments', 'a.png');
  const project = join(paths.workspaces, 'p1');
  for (const dir of [join(paths.history, 'attachments'), paths.config, paths.user, project]) {
    mkdirSync(dir, { recursive: true });
  }

  writeFileSync(paths.db, 'db');
  writeFileSync(attachment, 'x');
  writeFileSync(join(paths.config, 'settings.json'), '{}');
  writeFileSync(join(paths.user, 'memory.json'), '[]');
  writeFileSync(join(project, 'file.txt'), 'hello');
  assert.deepEqual(dataSizes(paths), { history: 3, workspaces: 5 });

  assert.equal(applyPendingClear(paths), false, 'does nothing without a request');
  assert.ok(existsSync(paths.db));

  scheduleClear(paths);
  assert.equal(applyPendingClear(paths), true);
  assert.ok(!existsSync(paths.db) && !existsSync(attachment) && !existsSync(project));
  assert.ok(existsSync(paths.history) && existsSync(paths.workspaces));
  assert.equal(readFileSync(join(paths.config, 'settings.json'), 'utf8'), '{}');
  assert.ok(existsSync(join(paths.user, 'memory.json')));
  assert.equal(applyPendingClear(paths), false, 'the request is used up');
});
