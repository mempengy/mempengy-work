// The bus the core says what happened on: who hears it, who stops listening, and what a failing listener does.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { EventBus } from '@mempengy/core/event-bus';

test('every listener of an event hears it, and one of another event does not', () => {
  const bus = new EventBus();
  const heard: string[] = [];
  bus.on('turnEnded', ({ text }) => heard.push(`a:${text}`));
  bus.on('turnEnded', ({ text }) => heard.push(`b:${text}`));
  bus.on('documentChanged', () => heard.push('document'));
  bus.emit('turnEnded', { threadId: 't1', text: 'done', outcome: 'done' });
  assert.deepEqual(heard, ['a:done', 'b:done']);
});

test('a listener that stopped listening hears nothing more', () => {
  const bus = new EventBus();
  let count = 0;
  const stop = bus.on('turnEnded', () => count++);
  bus.emit('turnEnded', { threadId: 't1', text: '', outcome: 'done' });
  stop();
  bus.emit('turnEnded', { threadId: 't1', text: '', outcome: 'done' });
  assert.equal(count, 1);
});

test('a listener that throws does not keep the others from hearing', () => {
  const bus = new EventBus();
  const originalError = console.error;
  console.error = () => undefined;
  let heard = false;
  try {
    bus.on('turnEnded', () => {
      throw new Error('broken');
    });
    bus.on('turnEnded', () => void (heard = true));
    bus.emit('turnEnded', { threadId: 't1', text: '', outcome: 'done' });
  } finally {
    console.error = originalError;
  }

  assert.equal(heard, true);
});
