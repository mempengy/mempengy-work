import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Redactor } from '@mempengy/core/container/control/redact';

test('a password sent as a Basic header is masked in every form a service may quote it in', () => {
  const password = 'pa:ss/word-1234';
  const header = `Basic ${Buffer.from(`ada:${password}`).toString('base64')}`;
  const redactor = new Redactor([header]);
  for (const quoted of [header, password, encodeURIComponent(password)]) {
    const answer = redactor.text(`refused ${quoted} for ada`);
    assert.ok(!answer.includes(password) && !answer.includes(quoted.replace('Basic ', '')), answer);
    assert.match(answer, /for ada$/);
  }
});
