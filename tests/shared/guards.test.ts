import { test } from 'node:test';
import assert from 'node:assert/strict';
import { errorMessage } from '../../src/shared/errors';
import { isRecord, str } from '../../src/shared/guards';
import { resolveSource } from '../../src/main/plugins';

test('errorMessage reads Errors, message-like objects and anything else', () => {
  assert.equal(errorMessage(new Error('boom')), 'boom');
  assert.equal(errorMessage({ message: 'from an object' }), 'from an object');
  assert.equal(errorMessage('plain'), 'plain');
  assert.equal(errorMessage(null), 'null');
  assert.equal(errorMessage(undefined), 'undefined');
});

test('isRecord accepts plain objects only; str accepts strings only', () => {
  assert.ok(isRecord({}));
  for (const value of [null, undefined, [], 'x', 3]) {
    assert.ok(!isRecord(value));
  }

  assert.equal(str('a'), 'a');
  assert.equal(str(3), undefined);
});

test('resolveSource treats anything that is not a known shape as unsupported, without throwing', () => {
  for (const value of [null, undefined, 7, [], {}, { source: 'github' }, { source: 'github', repo: 'not a repo' }, 'elsewhere']) {
    assert.equal(resolveSource(value).kind, 'unsupported');
  }

  assert.deepEqual(resolveSource({ source: 'github', repo: 'a/b', ref: 'main', sha: 'zz' }), { kind: 'github', repo: 'a/b', ref: 'main', sha: undefined });
  assert.deepEqual(resolveSource({ source: 'git-subdir', url: 'https://github.com/a/b.git', path: 'x' }), {
    kind: 'github',
    repo: 'a/b',
    ref: undefined,
    sha: undefined,
    subdir: 'x'
  });
  assert.deepEqual(resolveSource('./plugins/x'), { kind: 'relative', path: './plugins/x' });
});
