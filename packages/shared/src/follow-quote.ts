/** Where a comment's words went when the text under them was edited. */
import { anchorAt, matchQuote, placeQuote, type QuoteAnchor, type Span } from './quote-anchor';
import { changesBetween, type Change } from './text-changes';

export interface Followed {
  quote: string;
  anchor: QuoteAnchor | null;
}

export interface Tracked extends Followed {
  /** What the comment was first made on, when that is no longer its quote: an earlier version may bring it back. */
  originalQuote?: string | null;
}

/** `lost`: the words are gone. `null`: nothing about the comment changes. */
export type Following = Followed | 'lost' | null;

/** The share of a quote's letters that must survive an edit for the comment to stay on it: less is a rewrite. */
const KEPT_SHARE = 0.4;
/** A change this near a quote (characters) changes what is kept about its surroundings. */
const NEARBY = 100;
const MAX_QUOTE = 2000;

const countLetters = (text: string) => text.match(/[\p{L}\p{N}]/gu)?.length ?? 0;

/** A stretch of Markdown as the page shows it, near enough: what is stored is shown back to the reader as the quote. */
const toShown = (markdown: string) =>
  markdown
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\*\*|~~|`/g, '')
    .replace(/(?<![\p{L}\p{N}])[*_]|[*_](?![\p{L}\p{N}])/gu, '')
    .replace(/^\s*(?:#{1,6}|>|[-+]|\d+[.)])\s+/gm, '')
    .replace(/^\s*\||\|\s*$/gm, '')
    .trim();

/** The letters of the span that no change took. */
function countKept(text: string, [start, end]: Span, changes: Change[]) {
  let kept = 0;
  let from = start;
  for (const change of changes) {
    if (change.to <= start || change.from >= end) {
      continue;
    }

    kept += countLetters(text.slice(from, Math.max(from, change.from)));
    from = Math.max(from, change.to);
  }

  return kept + countLetters(text.slice(from, Math.max(from, end)));
}

/** Where the first character of a span is now. Text added just before it is not taken in; a replacement inside it is. */
function moveStart(at: number, end: number, changes: Change[]) {
  let shift = 0;
  for (const change of changes) {
    if (change.to <= at) {
      shift = change.newTo - change.to;
    } else if (change.from <= at) {
      return change.from === at && change.to <= end ? change.newFrom : change.newTo;
    }
  }

  return at + shift;
}

/** Where the end of a span is now. Text added just after it is not taken in. */
function moveEnd(start: number, at: number, changes: Change[]) {
  let shift = 0;
  for (const change of changes) {
    const isAddedAtEnd = change.from === at && change.to === at;
    if (change.to <= at && !isAddedAtEnd) {
      shift = change.newTo - change.to;
    } else if (change.from < at) {
      return change.from >= start && change.to === at ? change.newTo : change.newFrom;
    }
  }

  return at + shift;
}

/** The new places of a quote's lines, or null when too little of them is left. */
function moveSpans(before: string, spans: Span[], changes: Change[]): Span[] | null {
  const total = spans.reduce((sum, [start, end]) => sum + countLetters(before.slice(start, end)), 0);
  const moved: Span[] = [];
  let kept = 0;
  for (const span of spans) {
    const [start, end] = span;
    const survived = countKept(before, span, changes);
    kept += survived;
    if (survived) {
      moved.push([moveStart(start, end, changes), moveEnd(start, end, changes)]);
    }
  }

  return total && kept >= total * KEPT_SHARE ? moved : null;
}

/** The comment on words found by looking for them: after a move, or when an earlier text comes back. */
function findAgain(after: string, { quote, originalQuote }: Tracked): Followed | null {
  for (const wanted of [quote, originalQuote]) {
    const places = wanted ? matchQuote(after, wanted) : [];
    if (wanted && places.length === 1) {
      const spans = places[0];

      return { quote: wanted, anchor: anchorAt(after, [spans[0][0], spans[spans.length - 1][1]], wanted) };
    }
  }

  return null;
}

/** The lines of the quote in the old text. */
function spansOf(before: string, { quote, anchor }: Tracked): Span[] | null {
  const places = matchQuote(before, quote);

  return places.length === 1 ? places[0] : (placeQuote(before, quote, anchor)?.spans ?? null);
}

/** One text becoming another. */
interface Edit {
  before: string;
  after: string;
  changes: Change[];
}

/** Nothing touched the words: only how far into the text they are, and what is near them, can have changed. */
function followUntouched({ before, after, changes }: Edit, { quote, anchor }: Tracked, [start, end]: Span): Following {
  if (!anchor) {
    return null;
  }

  const isNear = changes.some((change) => change.from <= end + NEARBY && change.to >= start - NEARBY);
  if (isNear) {
    return { quote, anchor: anchorAt(after, [moveStart(start, end, changes), moveEnd(start, end, changes)], quote) };
  }

  const added = changes
    .filter((change) => change.to <= start)
    .reduce((sum, change) => sum + countLetters(after.slice(change.newFrom, change.newTo)) - countLetters(before.slice(change.from, change.to)), 0);

  return added ? { quote, anchor: { ...anchor, offset: anchor.offset + added } } : null;
}

/** Where one comment goes when `before` became `after`. */
function followOne(before: string, after: string, changes: Change[], comment: Tracked): Following {
  const spans = spansOf(before, comment);
  if (!spans) {
    // Its words were gone before this change, which may be the one that brings them back.
    return findAgain(after, comment);
  }

  const whole: Span = [spans[0][0], spans[spans.length - 1][1]];
  if (!changes.some((change) => change.from < whole[1] && change.to > whole[0])) {
    return followUntouched({ before, after, changes }, comment, whole);
  }

  const moved = moveSpans(before, spans, changes);
  if (!moved) {
    return findAgain(after, comment) ?? 'lost';
  }

  const lines = moved.map(([start, end]) => toShown(after.slice(start, end))).filter(Boolean);
  const wording = lines.join('\n').slice(0, MAX_QUOTE);
  if (!countLetters(wording)) {
    return findAgain(after, comment) ?? 'lost';
  }

  // A change of formatting alone leaves the quote as it was written.
  const isSameWording = wording.replace(/[^\p{L}\p{N}]/gu, '') === toShown(comment.quote).replace(/[^\p{L}\p{N}]/gu, '');
  const quote = isSameWording ? comment.quote : wording;

  return { quote, anchor: anchorAt(after, [moved[0][0], moved[moved.length - 1][1]], quote) };
}

/** Where each comment goes when the text `before` became `after`. The texts are compared once for all of them. */
export function followQuotes(before: string, after: string, comments: Tracked[]): Following[] {
  if (before === after || !comments.length) {
    return comments.map(() => null);
  }

  const changes = changesBetween(before, after);

  return comments.map((comment) => (comment.quote ? followOne(before, after, changes, comment) : null));
}
