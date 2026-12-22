import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { applyPendingClear, applyPendingReset, dataSizes, scheduleClear, scheduleReset } from '../../src/main/stored-data';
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

test('a scheduled reset deletes everything the app keeps, but not the instance lock or a linked folder', () => {
  const root = mkdtempSync(join(tmpdir(), 'reset-'));
  const paths = appPaths(join(root, 'app'), join(root, 'cache'));
  const linkedFolder = join(root, 'linked');
  for (const dir of [paths.history, paths.config, paths.user, paths.browser, paths.workspaces, paths.cache, linkedFolder]) {
    mkdirSync(dir, { recursive: true });
  }

  const deleted = [paths.db, join(paths.config, 'secrets.json'), join(paths.user, 'memory.json'), join(paths.browser, 'Cookies'), join(paths.cache, 'tool')];
  const lock = join(paths.browser, 'SingletonLock');
  const linkedFile = join(linkedFolder, 'mine.txt');
  for (const file of [...deleted, lock, linkedFile]) {
    writeFileSync(file, 'x');
  }

  symlinkSync(linkedFolder, join(paths.workspaces, 'link'));

  assert.equal(applyPendingReset(paths), false, 'does nothing without a request');
  assert.ok(existsSync(paths.db));

  scheduleReset(paths);
  assert.equal(applyPendingReset(paths), true);
  assert.deepEqual(deleted.filter(existsSync), []);
  assert.ok(!existsSync(paths.shared));
  assert.ok(existsSync(lock) && existsSync(linkedFile));
  assert.equal(applyPendingReset(paths), false, 'the request is used up');
});
