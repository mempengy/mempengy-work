import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SilentFilter } from '@mempengy/core/agent/silent';
import { StreamNormalizer, ThreadStream } from '@mempengy/core/agent/streaming/stream-normalizer';
import type { AgentEvent } from '@mempengy/shared/events';

/** What the chat shows of a message that arrives in these pieces. */
function shown(filter: SilentFilter, pieces: string[]): string {
  return pieces.map((piece) => filter.push(piece)).join('') + filter.end();
}

/** The same message whole, and one character at a time. */
function assertShown(message: string, expected: string) {
  assert.equal(shown(new SilentFilter(), [message]), expected);
  assert.equal(shown(new SilentFilter(), [...message]), expected);
}

test('a message that starts with the silent marker is not shown, however it is cut up', () => {
  assertShown('[silent]', '');
  assertShown('\n [Silent]\n', '');
  assertShown('[silent] The experts are still working.', '');
});

test('the silent marker after some text is left out, and the text is kept', () => {
  assertShown('Go with option B. [silent]', 'Go with option B.');
  assertShown('Go with option B.\n\n[silent]\n', 'Go with option B.');
});

test('other text is shown as it was written', () => {
  for (const text of [
    'Hello there.',
    '[[doc:3|Report]]\n',
    'See [sil',
    '[s',
    ' Two  spaces\n\nand lines \n',
    'Write [silent] to say nothing.',
    'items[silent]',
    '  '
  ]) {
    assertShown(text, text);
  }
});

test('each message is judged on its own', () => {
  const filter = new SilentFilter();
  assert.equal(shown(filter, ['[silent]']), '');
  assert.equal(shown(filter, ['Hello']), 'Hello');
});

const says = (content: string, ns: string[] = []) => [ns, 'messages', [{ _getType: () => 'ai', content }, {}]] as never;
const finished = (content: string) => [[], 'updates', { model: { messages: [{ _getType: () => 'ai', content }] } }] as never;

test('the stream leaves the silent marker out of the chat, and passes on text it held back', () => {
  const events: AgentEvent[] = [];
  const normalizer = new StreamNormalizer({ limit: 1000, thread: new ThreadStream(), emit: (event) => events.push(event) });
  const texts = () => events.flatMap((event) => (event.type === 'token' ? [event.text] : [])).join('');
  normalizer.accept(says('[sil'));
  normalizer.accept(says('ent]'));
  normalizer.accept(finished('[silent]'));
  assert.equal(texts(), '');
  normalizer.accept(says('Option B [s'));
  normalizer.accept(finished('Option B [s'));
  assert.equal(texts(), 'Option B [s');
});
