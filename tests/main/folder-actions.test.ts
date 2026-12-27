import { test } from 'node:test';
import assert from 'node:assert/strict';
import { webUrlOf } from '../../src/main/folder-actions';

test('a remote becomes the web page of its repository, without credentials', () => {
  const page = 'https://github.com/owner/repo';
  assert.equal(webUrlOf('git@github.com:owner/repo.git\n'), page);
  assert.equal(webUrlOf('ssh://git@github.com:22/owner/repo.git'), page);
  assert.equal(webUrlOf('https://someone:token@github.com/owner/repo.git'), page);
  assert.equal(webUrlOf('https://github.com/owner/repo/'), page);
});

test('a remote with no web page gives nothing', () => {
  assert.equal(webUrlOf('/srv/git/repo.git'), null);
  assert.equal(webUrlOf('file:///srv/git/repo.git'), null);
  assert.equal(webUrlOf(''), null);
});
