import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyEdits } from '@mempengy/core/agent/tools/edit-tools';

type ExactEdit = { old_string: string; new_string: string };

/** Test-only candidate syntax: one `@@` block with unified-diff style context, removed and added lines. */
function parseHunks(patch: string): ExactEdit[] {
  const parts = patch.split(/^@@$/m);
  const blocks = parts.slice(1, -1);
  if (parts[0] !== '' || parts.at(-1) !== '' || blocks.length === 0 || blocks.some((block) => block.trim() === '')) {
    throw new Error('Unsupported hunk format.');
  }

  return blocks.map((block) => {
    const oldLines: string[] = [];
    const newLines: string[] = [];
    let removed = false;
    let added = false;
    for (const line of block.replace(/^\n/, '').replace(/\n$/, '').split('\n')) {
      const marker = line[0];
      const text = line.slice(1);
      if (marker === ' ') {
        oldLines.push(text);
        newLines.push(text);
      } else if (marker === '-') {
        if (added) {
          throw new Error('Unsupported hunk order.');
        }

        removed = true;
        oldLines.push(text);
      } else if (marker === '+') {
        added = true;
        newLines.push(text);
      } else {
        throw new Error('Unsupported hunk line.');
      }
    }

    if (!removed || !added) {
      throw new Error('A hunk must remove and add text.');
    }

    return { old_string: `${oldLines.join('\n')}\n`, new_string: `${newLines.join('\n')}\n` };
  });
}

function applyPatch(source: string, patch: string): string {
  return applyEdits(source, parseHunks(patch)).text;
}

const original = [
  'export function total(items: number[]) {',
  '  let total = 0;',
  '  for (const item of items) {',
  '    total += item;',
  '  }',
  '  return total;',
  '}',
  ''
].join('\n');

const patch = [
  '@@',
  '   let total = 0;',
  '-  for (const item of items) {',
  '-    total += item;',
  '-  }',
  '+  for (const item of items) {',
  '+    total += item * 100;',
  '+  }',
  '   return total;',
  '@@'
].join('\n');

test('offline hunk replay changes only the exact requested region', () => {
  const changed = applyPatch(original, patch);
  assert.match(changed, /total \+= item \* 100/);
  assert.match(changed, /export function total/);
  assert.equal(changed.split('\n').length, original.split('\n').length);
});

test('duplicated hunks fail closed as ambiguous, like exact edits', () => {
  const duplicated = 'function f() {\n  return 1;\n}\nfunction g() {\n  return 1;\n}\n';
  const repeatedHunk = ['@@', '-  return 1;', '+  return 2;', '@@'].join('\n');
  assert.throws(() => applyPatch(duplicated, repeatedHunk), /appears 2 times/);
  assert.throws(() => applyEdits(duplicated, [{ old_string: '  return 1;\n', new_string: '  return 2;\n' }]), /appears 2 times/);
});

test('shifted indentation and stale source fail closed instead of guessing', () => {
  const shifted = original.replace('  return total;', '   return total;');
  const stale = original.replace('total += item;', 'total += item + 1;');
  assert.throws(() => applyPatch(shifted, patch), /old_string was not found/);
  assert.throws(() => applyPatch(stale, patch), /old_string was not found/);
  assert.throws(() => applyEdits(shifted, [{ old_string: '\n  return total;\n}', new_string: '\n  return sum;\n}' }]), /old_string was not found/);
});

test('a failed last hunk returns no partial result', () => {
  const twoHunks = ['@@', '-  let total = 0;', '+  let total = 1;', '@@', '-missing();', '+present();', '@@'].join('\n');
  assert.throws(() => applyPatch(original, twoHunks), /Edit 2: old_string was not found/);
  assert.match(original, /let total = 0;/);
});

test('the candidate does not beat exact edits on this fixture by serialized size', () => {
  const exact: ExactEdit[] = [
    {
      old_string: '  for (const item of items) {\n    total += item;\n  }\n',
      new_string: '  for (const item of items) {\n    total += item * 100;\n  }\n'
    }
  ];
  const exactBytes = Buffer.byteLength(JSON.stringify(exact));
  const hunkBytes = Buffer.byteLength(JSON.stringify(patch));
  assert.ok(exactBytes > 0 && hunkBytes > 0);
  assert.ok(hunkBytes > exactBytes, `${hunkBytes} candidate bytes should exceed ${exactBytes} exact-edit bytes`);
});
