import assert from 'node:assert/strict';
import { test } from 'node:test';
import { anchorAt, matchQuote, placeQuote } from '../../src/shared/quote-anchor';

const TEXT = 'Acme pricing. The team plan costs ten. Globex pricing. The team plan costs twelve.';
const second = TEXT.lastIndexOf('team plan');
const anchor = anchorAt(TEXT, [second, second + 9], 'team plan');
const startOf = (text: string) => placeQuote(text, 'team plan', anchor)?.spans[0][0];

test('a comment on the second copy of some words stays on the second copy', () => {
  assert.equal(startOf(TEXT), second);
  const edited = `A new opening line. ${TEXT}`;
  assert.equal(startOf(edited), edited.lastIndexOf('team plan'));
});

test('markdown syntax around the words does not change which copy is meant', () => {
  const markdown = TEXT.replace('Globex pricing.', '## Globex **pricing**.\n\n');
  assert.equal(startOf(markdown), markdown.lastIndexOf('team plan'));
});

test('when the meant copy is gone, the comment does not move to another', () => {
  assert.equal(startOf('Acme pricing. The team plan costs ten.'), undefined);
});

test('typing right beside the words does not lose them', () => {
  const edited = TEXT.replace('The team plan costs twelve', 'The new team plan now costs twelve');
  assert.equal(startOf(edited), edited.lastIndexOf('team plan'));
});

test('words that were the only copy are followed wherever they go', () => {
  const only = 'Alpha. The budget is tight. Omega.';
  const at = only.indexOf('budget');
  const saved = anchorAt(only, [at, at + 6], 'budget');
  assert.equal(placeQuote('Entirely different budget words', 'budget', saved)?.spans[0][0], 19);
});

test('identical surroundings are told apart by where the quote was', () => {
  const row = 'Item costs ten dollars each month for every seat on the plan you pick today. ';
  const text = row.repeat(5);
  const third = text.indexOf('seat', row.length * 2);
  const saved = anchorAt(text, [third, third + 4], 'seat');
  assert.equal(placeQuote(text, 'seat', saved)?.spans[0][0], third);
});

test('a comment without an anchor takes the first copy, and a quote of two lines is one place', () => {
  assert.equal(placeQuote(TEXT, 'team plan', null)?.spans[0][0], TEXT.indexOf('team plan'));
  assert.equal(matchQuote('one two one two', 'one\ntwo').length, 2);
});

test('a quote written as Markdown is found in the text it shows', () => {
  const found = (shown: string, quote: string) => matchQuote(shown, quote).map(([[start, end]]) => shown.slice(start, end));
  assert.deepEqual(found('The --confirm value must repeat.', 'The `--confirm` value must repeat.'), ['The --confirm value must repeat']);
  assert.deepEqual(found('Orders transaction budget. Do we accept', '3. **Orders transaction budget.** Do we accept'), [
    'Orders transaction budget. Do we accept'
  ]);
  assert.deepEqual(found('Read replicas$340$0', '| Read replicas | $340 | $0 |'), ['Read replicas$340$0']);
  assert.deepEqual(found('See the runbook first.', 'See [the runbook](https://example.com/a) first.'), ['See the runbook first']);
});

test('words that are gone are not found by their letters either', () => {
  assert.deepEqual(matchQuote('Acme raised prices.', '**Globex** added a tier'), []);
  assert.deepEqual(matchQuote('There are 3 of them', '**3**'), [], 'too little to tell apart');
});
