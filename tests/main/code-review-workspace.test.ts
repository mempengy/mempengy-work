import assert from 'node:assert/strict';
import test from 'node:test';
import type { DiffFile, DiffHunk, DiffLine } from '../../contrib/code-review/common/types';
import { buildSplitRows, countHiddenLines, hunkSection, splitChangedWords } from '../../contrib/code-review/window/diffRows';
import { buildFileTree, flattenTreeFiles } from '../../contrib/code-review/window/fileTree';
import { formatRelativeTime } from '../../contrib/code-review/window/relativeTime';

function line(kind: DiffLine['kind'], content: string, oldLine: number | null, newLine: number | null): DiffLine {
  return { kind, content, oldLine, newLine };
}

function file(path: string): DiffFile {
  return { path, status: 'modified', additions: 1, deletions: 0, isBinary: false, hunks: [] };
}

function hunk(newStart: number, newCount: number): DiffHunk {
  return { header: '', oldStart: newStart, oldCount: newCount, newStart, newCount, lines: [] };
}

test('buildSplitRows puts a removed line beside the added line that replaces it', () => {
  const rows = buildSplitRows([line('context', 'a', 1, 1), line('del', 'old', 2, null), line('add', 'new', null, 2), line('context', 'b', 3, 3)]);

  assert.equal(rows.length, 3);
  assert.equal(rows[1].left?.content, 'old');
  assert.equal(rows[1].right?.content, 'new');
  assert.equal(rows[0].left, rows[0].right);
});

test('buildSplitRows leaves the other side empty when a run has no partner', () => {
  const rows = buildSplitRows([line('del', 'x', 1, null), line('del', 'y', 2, null), line('add', 'z', null, 1)]);

  assert.equal(rows.length, 2);
  assert.equal(rows[0].right?.content, 'z');
  assert.equal(rows[1].left?.content, 'y');
  assert.equal(rows[1].right, null);
});

test('splitChangedWords marks only the middle of a line', () => {
  const words = splitChangedWords('        for: 5m', '        for: 10m');

  assert.deepEqual(words?.old, { prefix: '        for: ', changed: '5', suffix: 'm' });
  assert.deepEqual(words?.next, { prefix: '        for: ', changed: '10', suffix: 'm' });
});

test('splitChangedWords skips lines that share little', () => {
  assert.equal(splitChangedWords('alpha', 'zzzzzzzzzz'), null);
  assert.equal(splitChangedWords('same', 'same'), null);
});

test('countHiddenLines counts unchanged lines before and between hunks', () => {
  assert.equal(countHiddenLines(null, hunk(38, 14)), 37);
  assert.equal(countHiddenLines(hunk(38, 14), hunk(67, 7)), 15);
  assert.equal(countHiddenLines(hunk(1, 5), hunk(6, 3)), 0);
});

test('hunkSection returns the text after the closing @@', () => {
  assert.equal(hunkSection('@@ -110,12 +110,20 @@ spec:'), 'spec:');
  assert.equal(hunkSection('@@ -1,2 +1,2 @@'), '');
});

test('buildFileTree merges single-child folder chains into one row', () => {
  const tree = buildFileTree([file('src/main/java/uk/ac/ebi/Engine.java'), file('src/main/java/uk/ac/ebi/Cache.java'), file('README.md')]);

  assert.equal(tree.length, 2);
  const folder = tree[0];
  assert.equal(folder.kind, 'folder');
  if (folder.kind === 'folder') {
    assert.equal(folder.label, 'src/main/java/uk/ac/ebi');
    assert.equal(folder.fileCount, 2);
    assert.deepEqual(
      folder.children.map((child) => (child.kind === 'file' ? child.name : child.label)),
      ['Cache.java', 'Engine.java']
    );
  }
});

test('flattenTreeFiles follows the order the tree shows', () => {
  const tree = buildFileTree([file('b.txt'), file('docs/z.md'), file('docs/a.md'), file('a.txt')]);

  assert.deepEqual(
    flattenTreeFiles(tree).map((item) => item.path),
    ['docs/a.md', 'docs/z.md', 'a.txt', 'b.txt']
  );
});

test('formatRelativeTime gives the short form a thread shows', () => {
  const now = Date.UTC(2026, 11, 25, 12, 0, 0);

  assert.equal(formatRelativeTime(now - 10_000, now), 'just now');
  assert.equal(formatRelativeTime(now - 5 * 60_000, now), '5m ago');
  assert.equal(formatRelativeTime(now - 3 * 3_600_000, now), '3h ago');
  assert.equal(formatRelativeTime(now - 2 * 86_400_000, now), '2d ago');
  assert.equal(formatRelativeTime(now + 5000, now), 'just now');
  assert.match(formatRelativeTime(now - 90 * 86_400_000, now), /2026/);
});
