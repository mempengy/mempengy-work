import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createRedactingLogger, renderTemplate, type LogLevel } from '@mempengy/hub-sdk/context';
import { TemplateError } from '@mempengy/hub-sdk/errors';
import { checkModelAuthorizerConformance, findModelAuthorizationProblems } from '@mempengy/hub-sdk/testing';

describe('hub-sdk render', () => {
  const scope = { user: { attributes: { username: 'ada', uid: 1001 } }, projectId: 'p1' };

  it('fills identity attributes and the project id', () => {
    assert.equal(renderTemplate('/homes/{identity.username}/{projectId}', scope), '/homes/ada/p1');
    assert.equal(renderTemplate('{identity.uid}', scope), '1001');
  });

  it('rejects unsafe or missing values and unknown placeholders', () => {
    for (const username of ['a/b', '..', 'a..b', '', 'a\0b']) {
      assert.throws(() => renderTemplate('/h/{identity.username}', { user: { attributes: { username } } }), TemplateError, JSON.stringify(username));
    }

    assert.throws(() => renderTemplate('{identity.gid}', scope), TemplateError);
    assert.throws(() => renderTemplate('{claims.sub}', scope), TemplateError);
    assert.throws(() => renderTemplate('{identity.}', scope), TemplateError);
    assert.throws(() => renderTemplate('/x/{', scope), TemplateError);
  });
});

describe('hub-sdk logger', () => {
  it('redacts secret keys and bearer tokens', () => {
    const lines: [LogLevel, string, unknown][] = [];
    const logger = createRedactingLogger((level, message, fields) => lines.push([level, message, fields]));
    logger.info('call with Bearer abc.def', { accessToken: 'x', nested: { password: 'y', ok: 'visible' } });
    assert.deepEqual(lines[0], ['info', 'call with Bearer [redacted]', { accessToken: '[redacted]', nested: { password: '[redacted]', ok: 'visible' } }]);
  });
});

describe('hub-sdk model authorizer conformance helper', () => {
  it('flags malformed decisions and forbidden headers', () => {
    assert.deepEqual(findModelAuthorizationProblems({ allowed: false, cacheTtlSeconds: 0 }), []);
    assert.equal(findModelAuthorizationProblems({ allowed: true, headers: { Host: 'x' }, cacheTtlSeconds: 1 }).length, 1);
    assert.ok(findModelAuthorizationProblems({ allowed: 'yes', cacheTtlSeconds: -1 }).length >= 2);
    assert.ok(findModelAuthorizationProblems(null).length);
  });

  it('detects an authorizer that mutates its input', async () => {
    const problems = await checkModelAuthorizerConformance({
      authorize: async (input) => {
        input.user.id = 'changed';

        return { allowed: false, cacheTtlSeconds: 0 };
      }
    });
    assert.ok(problems.some((problem) => /mutated/.test(problem)));
  });
});
