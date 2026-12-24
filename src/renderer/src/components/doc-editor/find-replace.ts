import type { Node as ProseMirrorNode } from 'prosemirror-model';
import { Plugin, PluginKey } from 'prosemirror-state';
import { Decoration, DecorationSet, type EditorView } from 'prosemirror-view';

export interface FindOptions {
  isCaseSensitive: boolean;
  isWholeWord: boolean;
}

export interface TextRange {
  start: number;
  end: number;
}

export interface TextSegment {
  textStart: number;
  textEnd: number;
  pmStart: number;
}

export interface DocMatch {
  from: number;
  to: number;
}

const WORD_CHAR = /[\p{L}\p{N}_]/u;
const INLINE_OBJECT_CHAR = '\uFFFC';
const MAX_PREFILL_LENGTH = 200;

const findKey = new PluginKey<DecorationSet>('docFind');
const findPlugin = new Plugin<DecorationSet>({
  key: findKey,
  state: {
    init: () => DecorationSet.empty,
    apply: (transaction, decorationSet) =>
      (transaction.getMeta(findKey) as DecorationSet | undefined) ?? decorationSet.map(transaction.mapping, transaction.doc)
  },
  props: {
    decorations: (state) => findKey.getState(state)
  }
});

function isWordBoundary(text: string, start: number, end: number): boolean {
  const before = start > 0 ? text[start - 1] : '';
  const after = end < text.length ? text[end] : '';

  return !WORD_CHAR.test(before) && !WORD_CHAR.test(after);
}

/** Finds non-overlapping character ranges of `query` in `text`. */
export function findTextRanges(text: string, query: string, options: FindOptions): TextRange[] {
  if (!query || !text) {
    return [];
  }

  const haystack = options.isCaseSensitive ? text : text.toLowerCase();
  const needle = options.isCaseSensitive ? query : query.toLowerCase();
  const ranges: TextRange[] = [];
  let searchFrom = 0;

  while (searchFrom <= haystack.length - needle.length) {
    const index = haystack.indexOf(needle, searchFrom);
    if (index === -1) {
      break;
    }

    const end = index + needle.length;
    if (!options.isWholeWord || isWordBoundary(text, index, end)) {
      ranges.push({ start: index, end });
      searchFrom = end;
    } else {
      searchFrom = index + 1;
    }
  }

  return ranges;
}

interface InlineChild {
  isText: boolean;
  text?: string;
  nodeSize: number;
}

/** Builds a plain-text projection of a textblock alongside offsets back into ProseMirror positions. */
export function buildTextSegments(
  content: { forEach: (callback: (child: InlineChild, offset: number) => void) => void },
  blockStart: number
): { text: string; segments: TextSegment[] } {
  let text = '';
  const segments: TextSegment[] = [];

  content.forEach((child, offset) => {
    if (child.isText) {
      const chunk = child.text ?? '';
      const textStart = text.length;
      text += chunk;
      segments.push({ textStart, textEnd: text.length, pmStart: blockStart + offset });
    } else {
      // Non-text inline nodes (mentions, artifact links, line breaks) separate adjacent text.
      text += INLINE_OBJECT_CHAR;
    }
  });

  return { text, segments };
}

/** Maps a plain-text range within a textblock to ProseMirror document positions. */
export function mapRangeToPm(range: TextRange, segments: TextSegment[]): DocMatch | null {
  if (range.end <= range.start) {
    return null;
  }

  const startSegment = segments.find((segment) => range.start >= segment.textStart && range.start < segment.textEnd);
  const lastIndex = range.end - 1;
  const endSegment = segments.find((segment) => lastIndex >= segment.textStart && lastIndex < segment.textEnd);
  if (!startSegment || !endSegment) {
    return null;
  }

  return {
    from: startSegment.pmStart + (range.start - startSegment.textStart),
    to: endSegment.pmStart + (range.end - endSegment.textStart)
  };
}

/** Walks all textblocks in a ProseMirror document and collects matching ranges. */
export function findMatchesInDoc(doc: ProseMirrorNode, query: string, options: FindOptions): DocMatch[] {
  if (!query) {
    return [];
  }

  const matches: DocMatch[] = [];
  doc.descendants((node, position) => {
    if (!node.isTextblock) {
      return true;
    }

    const { text, segments } = buildTextSegments(node.content, position + 1);
    for (const range of findTextRanges(text, query, options)) {
      const mapped = mapRangeToPm(range, segments);
      if (mapped) {
        matches.push(mapped);
      }
    }

    return false;
  });

  return matches;
}

function ensureFindPlugin(view: EditorView): void {
  if (!view.state.plugins.includes(findPlugin)) {
    view.updateState(view.state.reconfigure({ plugins: [...view.state.plugins, findPlugin] }));
  }
}

/** Highlights every match in the document and marks the active one distinctly. */
export function applyFindDecorations(view: EditorView, matches: DocMatch[], activeIndex: number): void {
  ensureFindPlugin(view);
  const decorations = matches.map((match, i) =>
    Decoration.inline(match.from, match.to, { class: i === activeIndex ? 'find-match find-match-active' : 'find-match' })
  );
  const transaction = view.state.tr.setMeta(findKey, DecorationSet.create(view.state.doc, decorations)).setMeta('addToHistory', false);
  view.dispatch(transaction);
}

/** Removes all find highlight decorations from the document. */
export function clearFindDecorations(view: EditorView): void {
  if (!view.state.plugins.includes(findPlugin)) {
    return;
  }

  const transaction = view.state.tr.setMeta(findKey, DecorationSet.empty).setMeta('addToHistory', false);
  view.dispatch(transaction);
}

/** Scrolls the active match comfortably into view inside the document scroller. */
export function scrollToMatch(view: EditorView, scroller: HTMLElement | null, match: DocMatch): void {
  if (!scroller) {
    return;
  }

  try {
    const startCoords = view.coordsAtPos(match.from);
    const endCoords = view.coordsAtPos(match.to);
    const scrollerRect = scroller.getBoundingClientRect();
    const padding = 48;
    const matchTop = Math.min(startCoords.top, endCoords.top);
    const matchBottom = Math.max(startCoords.bottom, endCoords.bottom);

    if (matchTop < scrollerRect.top + padding) {
      scroller.scrollTop -= scrollerRect.top + padding - matchTop;
    } else if (matchBottom > scrollerRect.bottom - padding) {
      scroller.scrollTop += matchBottom - (scrollerRect.bottom - padding);
    }
  } catch {
    // Positions may briefly fall outside the layout during rapid updates.
  }
}

/** Replaces a single match when the editor is writable. Returns true if replaced. */
export function replaceMatch(view: EditorView, match: DocMatch, replacement: string): boolean {
  if (!view.editable) {
    return false;
  }

  view.dispatch(view.state.tr.insertText(replacement, match.from, match.to));

  return true;
}

/** Replaces all matches in reverse order inside one transaction for single-step undo. */
export function replaceAllMatches(view: EditorView, matches: DocMatch[], replacement: string): number {
  if (!view.editable || !matches.length) {
    return 0;
  }

  const transaction = view.state.tr;
  for (let i = matches.length - 1; i >= 0; i--) {
    const match = matches[i];
    transaction.insertText(replacement, match.from, match.to);
  }

  view.dispatch(transaction);

  return matches.length;
}

/** Returns the current single-line body selection, if suitable for pre-filling the Find input. */
export function getSelectedSearchText(view: EditorView): string {
  const { from, to, empty } = view.state.selection;
  if (empty) {
    return '';
  }

  const selected = view.state.doc.textBetween(from, to, '\n');
  if (selected.includes('\n') || selected.length > MAX_PREFILL_LENGTH) {
    return '';
  }

  return selected;
}
