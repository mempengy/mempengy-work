import assert from 'node:assert/strict';
import { test } from 'node:test';
import { joinTitle, NO_TITLE, retitle, splitTitle, toPlainTitle } from '../../src/shared/doc-title';

test('the first heading of a document is its title, and the rest its body', () => {
  const { title, body } = splitTitle('# Plan\n\nAlpha\n\n# Later\n');
  assert.equal(title.text, 'Plan');
  assert.equal(body, 'Alpha\n\n# Later\n');
  assert.equal(joinTitle(title, body), '# Plan\n\nAlpha\n\n# Later\n');
});

test('a document that does not open with a title is all body', () => {
  assert.deepEqual(splitTitle('#hashtag\n'), { title: NO_TITLE, body: '#hashtag\n' });
  assert.deepEqual(splitTitle('Alpha\n\n# Later\n'), { title: NO_TITLE, body: 'Alpha\n\n# Later\n' });
  assert.equal(joinTitle(NO_TITLE, 'Alpha\n'), 'Alpha\n');
});

test('a heading that opens a body with no title stays in the body', () => {
  const saved = joinTitle(NO_TITLE, '# Section\n');
  assert.equal(saved, '#\n\n# Section\n');
  assert.equal(splitTitle(saved).body, '# Section\n');
});

test('any words typed as a title come back as typed', () => {
  for (const words of ['# Plan', 'C#', 'Issue #', '#', '**not bold**', 'a_b_ *c*', '<br>', '[x](y)', 'back\\slash', '~~no~~']) {
    assert.equal(splitTitle(joinTitle({ text: words, line: null }, 'Body\n')).title.text, words);
  }
});

test('a title whose words did not change keeps its formatting, and an emptied one keeps its place', () => {
  const { title } = splitTitle('# **Bold** plan\n');
  assert.equal(joinTitle(title, ''), '# **Bold** plan\n');
  assert.equal(joinTitle({ ...title, text: 'Calm plan' }, ''), '# Calm plan\n');
  assert.equal(joinTitle({ ...title, text: '' }, 'Body\n'), '#\n\nBody\n');
});

test('a character reference in a heading is the character it stands for, and a title that spells one out stays as typed', () => {
  assert.equal(toPlainTitle('Security &amp; Architecture &#8212; review'), 'Security & Architecture — review');
  assert.equal(toPlainTitle('Writing \\&amp; in HTML'), 'Writing &amp; in HTML');
  assert.equal(splitTitle(retitle('', 'Writing &amp; in HTML')).title.text, 'Writing &amp; in HTML');
});
