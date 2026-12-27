import assert from 'node:assert/strict';
import { addQuote, clearQuotes, quotesOf, splitQuotes, withQuotes } from '../src/renderer/src/quotes';

const chat = 'chat';
clearQuotes(chat);
addQuote(chat, '  Acme raised prices 12%  ', 'Pricing brief');
addQuote(chat, 'Acme raised prices 12%', 'Pricing brief'); // duplicate
addQuote(chat, 'line one\n\nline three');
addQuote(chat, '   ');
assert.equal(quotesOf(chat).length, 2);
assert.equal(quotesOf('another chat').length, 0);

const msg = withQuotes('Why did they do that?', quotesOf(chat));
assert.ok(msg.startsWith('**From “Pricing brief”**\n> Acme raised prices 12%\n\n> line one\n>\n> line three\n\nWhy did they do that?'));
const back = splitQuotes(msg);
assert.deepEqual(back.quotes, [
  { from: 'Pricing brief', text: 'Acme raised prices 12%' },
  { from: undefined, text: 'line one\n\nline three' }
]);
assert.equal(back.question, 'Why did they do that?');

assert.deepEqual(splitQuotes('just a question'), { quotes: [], question: 'just a question' });
assert.equal(withQuotes('hi', []), 'hi');
// a question that itself begins with a quote mark in the middle stays intact
assert.equal(splitQuotes('hello\n> not a leading quote').question, 'hello\n> not a leading quote');
// a quote-only message round-trips
assert.deepEqual(splitQuotes('> only').quotes, [{ from: undefined, text: 'only' }]);
console.log('quotes: all checks passed');
