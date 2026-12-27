import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { EditorView } from 'prosemirror-view';
import { buildTextSegments, findTextRanges, mapRangeToPm, replaceAllMatches, replaceMatch } from '../../src/renderer/src/components/doc-editor/find-replace';

describe('findTextRanges', () => {
  it('returns empty for empty query or empty text', () => {
    assert.deepEqual(findTextRanges('hello world', '', { isCaseSensitive: false, isWholeWord: false }), []);
    assert.deepEqual(findTextRanges('', 'hello', { isCaseSensitive: false, isWholeWord: false }), []);
  });

  it('finds case-insensitive matches by default', () => {
    const ranges = findTextRanges('Hello hello HELLO', 'hello', { isCaseSensitive: false, isWholeWord: false });
    assert.deepEqual(ranges, [
      { start: 0, end: 5 },
      { start: 6, end: 11 },
      { start: 12, end: 17 }
    ]);
  });

  it('respects case sensitivity', () => {
    const ranges = findTextRanges('Hello hello HELLO', 'hello', { isCaseSensitive: true, isWholeWord: false });
    assert.deepEqual(ranges, [{ start: 6, end: 11 }]);
  });

  it('respects whole word boundaries including punctuation', () => {
    const ranges = findTextRanges('cat scatter cat. _cat cat_ (cat)', 'cat', { isCaseSensitive: false, isWholeWord: true });
    assert.deepEqual(ranges, [
      { start: 0, end: 3 },
      { start: 12, end: 15 },
      { start: 28, end: 31 }
    ]);
  });

  it('returns non-overlapping matches', () => {
    const ranges = findTextRanges('aaaa', 'aa', { isCaseSensitive: false, isWholeWord: false });
    assert.deepEqual(ranges, [
      { start: 0, end: 2 },
      { start: 2, end: 4 }
    ]);
  });
});

describe('buildTextSegments and mapRangeToPm', () => {
  it('maps matches across adjacent styled text nodes', () => {
    const children = [
      { isText: true, text: 'hello ', nodeSize: 6 },
      { isText: true, text: 'world', nodeSize: 5 }
    ];
    const content = {
      forEach: (callback: (child: { isText: boolean; text?: string; nodeSize: number }, offset: number) => void) => {
        let offset = 0;
        for (const child of children) {
          callback(child, offset);
          offset += child.nodeSize;
        }
      }
    };

    const { text, segments } = buildTextSegments(content, 10);
    assert.equal(text, 'hello world');
    const ranges = findTextRanges(text, 'lo wo', { isCaseSensitive: false, isWholeWord: false });
    assert.deepEqual(ranges, [{ start: 3, end: 8 }]);
    assert.deepEqual(mapRangeToPm(ranges[0], segments), { from: 13, to: 18 });
  });

  it('does not bridge matches across non-text inline nodes', () => {
    const children = [
      { isText: true, text: 'foo', nodeSize: 3 },
      { isText: false, nodeSize: 1 },
      { isText: true, text: 'bar', nodeSize: 3 }
    ];
    const content = {
      forEach: (callback: (child: { isText: boolean; text?: string; nodeSize: number }, offset: number) => void) => {
        let offset = 0;
        for (const child of children) {
          callback(child, offset);
          offset += child.nodeSize;
        }
      }
    };

    const { text, segments } = buildTextSegments(content, 5);
    assert.equal(findTextRanges(text, 'foobar', { isCaseSensitive: false, isWholeWord: false }).length, 0);
    const barRanges = findTextRanges(text, 'bar', { isCaseSensitive: false, isWholeWord: false });
    assert.deepEqual(mapRangeToPm(barRanges[0], segments), { from: 9, to: 12 });
  });
});

describe('replace guards and batching', () => {
  it('refuses to replace when view is read-only', () => {
    let dispatched = 0;
    const readOnlyView = {
      editable: false,
      state: { tr: {} },
      dispatch: () => {
        dispatched++;
      }
    } as unknown as EditorView;

    assert.equal(replaceMatch(readOnlyView, { from: 1, to: 4 }, 'new'), false);
    assert.equal(replaceAllMatches(readOnlyView, [{ from: 1, to: 4 }], 'new'), 0);
    assert.equal(dispatched, 0);
  });

  it('applies replaceAll in reverse document order in a single transaction', () => {
    const calls: Array<{ text: string; from: number; to: number }> = [];
    let dispatched = 0;
    const transaction = {
      insertText(text: string, from: number, to: number) {
        calls.push({ text, from, to });

        return transaction;
      }
    };
    const writableView = {
      editable: true,
      state: { tr: transaction },
      dispatch: () => {
        dispatched++;
      }
    } as unknown as EditorView;

    const count = replaceAllMatches(
      writableView,
      [
        { from: 2, to: 5 },
        { from: 10, to: 13 }
      ],
      'xyz'
    );

    assert.equal(count, 2);
    assert.equal(dispatched, 1);
    assert.deepEqual(calls, [
      { text: 'xyz', from: 10, to: 13 },
      { text: 'xyz', from: 2, to: 5 }
    ]);
  });
});
