import assert from 'node:assert/strict';
import { test } from 'node:test';
import { splitFreshWords } from '../src/renderer/src/lib/fresh-words';

const rebuild = ({ settled, words, trailing }: ReturnType<typeof splitFreshWords>) => settled + words.map((word) => word.text).join('') + trailing;

test('only the newest words are cut out, and nothing is lost', () => {
  const text = 'one two\n\nthree four ';
  const cut = splitFreshWords(text, 2);

  assert.equal(cut.settled, 'one two');
  assert.deepEqual(
    cut.words.map((word) => word.text),
    ['\n\nthree', ' four']
  );
  assert.equal(cut.trailing, ' ');
  assert.equal(rebuild(cut), text);
});

test('a word is known by the same place after more text arrives', () => {
  const before = splitFreshWords('one two three', 2);
  const after = splitFreshWords('one two three four', 2);

  assert.equal(before.words[1].offset, after.words[0].offset);
  assert.equal(before.words[1].text, after.words[0].text);
});

test('a short or empty text has nothing settled', () => {
  assert.equal(splitFreshWords('one two', 5).settled, '');
  assert.equal(rebuild(splitFreshWords('  one two', 5)), '  one two');
  assert.deepEqual(splitFreshWords('', 5), { settled: '', words: [], trailing: '' });
});
