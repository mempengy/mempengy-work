import assert from 'node:assert/strict';
import { partialString } from '@mempengy/shared/partial';

const full = JSON.stringify({ artifact_id: 3, heading: 'Pricing', markdown: 'Line one\n\n| a | b |\n"quoted" \\ café ✓' });
// every prefix parses without throwing, text only grows, and it ends equal to the real value
let prev = '';
for (let i = 0; i <= full.length; i++) {
  const parsed = partialString(full.slice(0, i), 'markdown');
  if (!parsed) {
    continue;
  }

  assert.ok(parsed.value.startsWith(prev), `monotonic at ${i}`);
  prev = parsed.value;
}

assert.equal(prev, 'Line one\n\n| a | b |\n"quoted" \\ café ✓');
assert.equal(partialString(full, 'heading')!.closed, true);
assert.equal(partialString('{"heading":"Pri', 'heading')!.closed, false);
assert.equal(partialString('{"heading":"Pri', 'markdown'), null);
assert.equal(partialString('{"markdown":"a\\', 'markdown')!.value, 'a', 'a half escape waits');
assert.equal(partialString('{"markdown":"\\u00e', 'markdown')!.value, '', 'a half \\u waits');
assert.equal(partialString('{"markdown":"\\u00e9x', 'markdown')!.value, 'éx');
console.log('partial: all checks passed');
