import assert from 'node:assert/strict';
import { test } from 'node:test';
import { followQuotes, type Following, type Tracked } from '@mempengy/shared/follow-quote';
import { matchQuote } from '@mempengy/shared/quote-anchor';

const DOC = '# Review\n\nAcme raised prices by 12% this quarter.\n\nGlobex added a free tier.\n';
const QUOTE = 'Acme raised prices by 12%';

const follow = (before: string, after: string, comment: Partial<Tracked> = {}) => followQuotes(before, after, [{ quote: QUOTE, anchor: null, ...comment }])[0];
const edit = (from: string, to: string) => follow(DOC, DOC.replace(from, to));
const quoteOf = (result: Following) => (result && result !== 'lost' ? result.quote : result);

test('a word changed or added inside the quote is taken in', () => {
  assert.equal(quoteOf(edit('12%', '15%')), 'Acme raised prices by 15%');
  assert.equal(quoteOf(edit('raised prices', 'raised its prices')), 'Acme raised its prices by 12%');
  assert.equal(quoteOf(edit('raised', 'riased')), 'Acme riased prices by 12%');
});

test('text added just before or after the quote is left out', () => {
  // Without stored surroundings there is nothing to bring up to date, so nothing changes at all.
  assert.equal(edit('Acme raised', 'Reports say Acme raised'), null);
  assert.equal(edit('12% this', '12% again this'), null);
});

test('a quote with part of it deleted shrinks to what is left', () => {
  assert.equal(quoteOf(edit(' by 12%', '')), 'Acme raised prices');
});

test('a quote deleted or rewritten is lost', () => {
  assert.equal(edit('Acme raised prices by 12% this quarter.', ''), 'lost');
  assert.equal(edit('Acme raised prices by 12%', 'Initech doubled storage fees'), 'lost');
});

test('words that come back are found again, by the latest quote or the first one', () => {
  const gone = DOC.replace('Acme raised prices by 12% this quarter.', 'Nothing here.');
  assert.equal(quoteOf(follow(gone, DOC)), QUOTE);
  assert.equal(quoteOf(follow(gone, DOC, { quote: 'Acme cut costs', originalQuote: QUOTE })), QUOTE);
});

test('a paragraph moved without change keeps its comment', () => {
  const moved = '# Review\n\nGlobex added a free tier.\n\nAcme raised prices by 12% this quarter.\n';
  assert.equal(quoteOf(follow(DOC, moved)) ?? QUOTE, QUOTE);
});

test('of two copies, the one edited is the one followed', () => {
  const twice = 'First: the team plan costs ten.\n\nSecond: the team plan costs ten.\n';
  const second = twice.lastIndexOf('team plan');
  const anchor = { prefix: 'firsttheteamplancoststensecondthe', suffix: 'coststen', offset: 33, copies: 2 };
  const result = follow(twice, `${twice.slice(0, second)}group plan${twice.slice(second + 'team plan'.length)}`, { quote: 'team plan', anchor });
  assert.equal(quoteOf(result), 'group plan');
  assert.ok(result && result !== 'lost' && result.anchor?.prefix.endsWith('secondthe'));
});

test('formatting alone leaves the quote as it was', () => {
  assert.equal(quoteOf(edit('raised prices', '**raised prices**')), QUOTE);
});

test('rows of a table are followed one by one', () => {
  const table = '| Orders | High |\n| Billing | Low |\n';
  const result = follow(table, '| Orders | Medium |\n', { quote: 'Orders | High' });
  assert.equal(quoteOf(result), 'Orders | Medium');
});

test('a comment follows a paragraph that is split or joined', () => {
  const split = DOC.replace('prices by', 'prices\n\nby');
  // The words are the same, so the quote stays as written and is still found in the two paragraphs.
  assert.equal(quoteOf(follow(DOC, split)), QUOTE);
  assert.equal(matchQuote(split, QUOTE).length, 1);
  assert.notEqual(follow(split, DOC, { quote: 'Acme raised prices\n\nby 12%' }), 'lost');
});

test('a list item edited beside a removed one keeps its comment', () => {
  const list = '- Acme raised prices\n- Globex added a tier\n';
  assert.equal(quoteOf(follow(list, '- Acme raised list prices\n', { quote: 'Acme raised prices' })), 'Acme raised list prices');
});

test('a followed quote can be found in the new text', () => {
  const after = DOC.replace('prices by 12%', '**list prices** by 15%');
  const result = follow(DOC, after);
  assert.ok(result && result !== 'lost');
  assert.equal(matchQuote(after, result.quote).length, 1);
});

test('a save of a long document with many comments stays quick', () => {
  const paragraphs = Array.from(
    { length: 1500 },
    (_, i) => `Paragraph ${i}: the migration moves the orders module behind a facade and keeps both writes in step until cutover.`
  );
  const before = paragraphs.join('\n\n');
  const after = before.replace('Paragraph 700: the migration', 'Paragraph 700: the planned migration');
  const comments = Array.from({ length: 50 }, (_, i) => ({ quote: `Paragraph ${i * 30}: the migration`, anchor: null }));
  const started = performance.now();
  const results = followQuotes(before, after, comments);
  const elapsed = performance.now() - started;
  assert.ok(before.length > 150_000 && elapsed < 250, `took ${elapsed}ms`);
  assert.equal(results.length, 50);
});
