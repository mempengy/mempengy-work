import assert from 'node:assert/strict';
import test from 'node:test';
import type { CommentThread, DiffFile, DiffHunk, DiffLine, PrivateNote } from '@mempengy/shared/features/code-review/common/types';
import { buildSplitRows, countHiddenLines, hunkSection, prepareHunks, splitChangedWords } from '@mempengy/features/code-review/window/diffRows';
import { growFill, openedLines, EXPAND_STEP } from '@mempengy/features/code-review/window/contextLines';
import { highlightText, languageFor } from '@mempengy/features/code-review/window/highlightCache';
import { indexAttachments, NO_ATTACHMENTS } from '@mempengy/features/code-review/window/lineAttachments';
import type { PendingDraftBox } from '@mempengy/features/code-review/window/state';
import { buildFileTree, flattenTreeFiles } from '@mempengy/features/code-review/window/fileTree';
import { formatRelativeTime } from '@mempengy/features/code-review/window/relativeTime';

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

function thread(id: string, side: 'old' | 'new', lineStart: number): CommentThread {
  return { id, filePath: 'a.ts', side, lineStart, lineEnd: lineStart, isResolved: false, isRemote: false, comments: [] };
}

test('indexAttachments files each thread, finding and draft under its line', () => {
  const finding = { id: 'n1', remoteThreadId: null, parentNoteId: null, side: 'new', line: 7 } as unknown as PrivateNote;
  const reply = { id: 'n2', remoteThreadId: 't1', parentNoteId: null, side: 'new', line: 7 } as unknown as PrivateNote;
  const answer = { id: 'n3', remoteThreadId: null, parentNoteId: 'n1', side: 'new', line: 7 } as unknown as PrivateNote;
  const draft = { id: 'd1', filePath: 'a.ts', side: 'old', line: 3 } as unknown as PendingDraftBox;
  const index = indexAttachments([thread('t1', 'new', 7)], [finding, reply, answer], [draft], true);

  assert.equal(index.get('new:7')?.threads.length, 1);
  assert.deepEqual(
    index.get('new:7')?.notes.map((note) => note.id),
    ['n1']
  );
  assert.equal(index.get('old:3')?.drafts.length, 1);
  assert.equal(index.get('new:8'), undefined);
});

test('indexAttachments leaves findings out when they are hidden, and shares one empty index when there is nothing', () => {
  const finding = { id: 'n1', remoteThreadId: null, parentNoteId: null, side: 'new', line: 7 } as unknown as PrivateNote;

  assert.equal(indexAttachments([], [finding], [], false), NO_ATTACHMENTS);
  assert.equal(indexAttachments([], [], [], true), NO_ATTACHMENTS);
});

test('prepareHunks works out rows, gaps and the section once per hunk', () => {
  const first: DiffHunk = {
    header: '@@ -1,2 +1,2 @@',
    oldStart: 1,
    oldCount: 2,
    newStart: 1,
    newCount: 2,
    lines: [line('del', 'a', 1, null), line('add', 'b', null, 1)]
  };
  const second: DiffHunk = {
    header: '@@ -20,1 +20,1 @@ function run() {',
    oldStart: 20,
    oldCount: 1,
    newStart: 20,
    newCount: 1,
    lines: [line('context', 'c', 20, 20)]
  };
  const prepared = prepareHunks([first, second]);

  assert.equal(prepared.length, 2);
  assert.equal(prepared[0].rows.length, 1);
  assert.equal(prepared[0].hiddenLines, 0);
  assert.equal(prepared[1].hiddenLines, 17);
  assert.equal(prepared[1].section, 'function run() {');
});

test('highlightText remembers its answers and gives null without a language', () => {
  assert.equal(highlightText(undefined, 'const a = 1;'), null);
  assert.equal(highlightText('typescript', ''), null);
  const first = highlightText('typescript', 'const answer = 42;');

  assert.ok(first?.includes('hljs-'));
  assert.equal(highlightText('typescript', 'const answer = 42;'), first);
  assert.equal(languageFor('src/a.tsx'), 'typescript');
});

test('growFill opens a step toward one end, or all that is left', () => {
  const [prepared] = prepareHunks([{ header: '@@ -51,2 +61,2 @@', oldStart: 51, oldCount: 2, newStart: 61, newCount: 2, lines: [] }]);

  assert.equal(prepared.hiddenLines, 60);
  assert.deepEqual(growFill(prepared, { up: 0, down: 0 }, 'up'), { up: EXPAND_STEP, down: 0 });
  assert.deepEqual(growFill(prepared, { up: 20, down: 0 }, 'down'), { up: 20, down: EXPAND_STEP });
  assert.deepEqual(growFill(prepared, { up: 20, down: 20 }, 'all'), { up: 40, down: 20 });
  assert.deepEqual(growFill(prepared, { up: 59, down: 0 }, 'up'), { up: 60, down: 0 });
});

test('openedLines numbers the lines it opens on both sides and counts what is left', () => {
  const fileLines = Array.from({ length: 80 }, (_, i) => `line ${i + 1}`);
  const [prepared] = prepareHunks([{ header: '@@ -51,2 +61,2 @@', oldStart: 51, oldCount: 2, newStart: 61, newCount: 2, lines: [] }]);
  const opened = openedLines(prepared, { up: 3, down: 2 }, fileLines);

  assert.deepEqual(
    opened.top.map((entry) => [entry.newLine, entry.oldLine, entry.content]),
    [
      [1, -9, 'line 1'],
      [2, -8, 'line 2']
    ]
  );
  assert.deepEqual(
    opened.bottom.map((entry) => entry.newLine),
    [58, 59, 60]
  );
  assert.equal(opened.bottom[2].oldLine, 50);
  assert.equal(opened.remaining, 55);
});
