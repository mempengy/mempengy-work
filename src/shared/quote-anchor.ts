/**
 * A comment is tied to words, and the same words can stand in several places. What surrounds them is kept with the comment, to tell
 * those places apart. It is compared as letters and digits only, so that the editor's text and its Markdown agree.
 */
export interface QuoteAnchor {
  /** What came before the quote, nearest last, and after it. */
  prefix: string;
  suffix: string;
  /** How far into the text the quote was: it settles places whose surroundings are the same. */
  offset: number;
  /** How many places read like the quote when it was last seen. */
  copies: number;
}

/** A stretch of the searched text, as character offsets. */
export type Span = [start: number, end: number];

const CONTEXT = 48;
/** This share of the surroundings still agreeing makes a place the one that was meant. */
const SURE_SHARE = 0.5;

const toComparable = (text: string) => text.replace(/[^\p{L}\p{N}]+/gu, '').toLowerCase();

/** The fewest letters and digits a line needs to be looked for by them alone: fewer would be found nearly anywhere. */
const MIN_LOOSE = 4;

type LetterIndex = { letters: string; spans: Span[] };

/** The last text indexed. Every comment on a document asks about the same one. */
let indexed: { text: string; index: LetterIndex } | undefined;

/** The letters and digits of a text, and where each stood in it. */
function indexLetters(text: string): LetterIndex {
  if (indexed?.text === text) {
    return indexed.index;
  }

  let letters = '';
  const spans: Span[] = [];
  for (const { 0: character, index } of text.matchAll(/[\p{L}\p{N}]/gu)) {
    for (const unit of character.toLowerCase()) {
      letters += unit;
      for (let i = 0; i < unit.length; i++) {
        spans.push([index, index + character.length]);
      }
    }
  }

  indexed = { text, index: { letters, spans } };

  return indexed.index;
}

/** The first letter at or after a place in the text, or -1. */
function letterFrom(spans: Span[], from: number) {
  let low = 0;
  let high = spans.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (spans[middle][0] < from) {
      low = middle + 1;
    } else {
      high = middle;
    }
  }

  return low < spans.length ? low : -1;
}

/** What a line of Markdown shows, as letters and digits: without link addresses and the number of a list item. */
const toShown = (line: string) => toComparable(line.replace(/\]\([^)]*\)/g, ']').replace(/^\s*\d+[.)]\s+/, ''));

/** Finds a line in a text from a place on. */
type Finder = (line: string, from: number) => Span | null;

const findExact =
  (text: string): Finder =>
  (line, from) => {
    const at = text.indexOf(line, from);

    return at < 0 ? null : [at, at + line.length];
  };

/** Finds a line by its letters and digits, so that a quote written as Markdown is found in the text it shows. */
function findLoose(text: string): Finder {
  const { letters, spans } = indexLetters(text);

  return (line, from) => {
    const wanted = toShown(line);
    if (wanted.length < MIN_LOOSE) {
      return null;
    }

    const start = letterFrom(spans, from);
    const at = start < 0 ? -1 : letters.indexOf(wanted, start);

    return at < 0 ? null : [spans[at][0], spans[at + wanted.length - 1][1]];
  };
}

function findPlaces(lines: string[], find: Finder): Span[][] {
  const first = lines.findIndex((line) => find(line, 0));
  if (first < 0) {
    return [];
  }

  const [lead, ...rest] = lines.slice(first);
  const places: Span[][] = [];
  for (let found = find(lead, 0); found; found = find(lead, found[0] + 1)) {
    const spans: Span[] = [found];
    let end = found[1];
    for (const line of rest) {
      const next = find(line, end);
      if (next) {
        end = next[1];
        spans.push(next);
      }
    }

    places.push(spans);
  }

  return places;
}

/**
 * Every place the quote stands. A quote of several lines is one place: its first line, then the following ones after it. A quote
 * found nowhere as written is looked for by its letters and digits.
 */
export function matchQuote(text: string, quote: string): Span[][] {
  const lines = quote
    .split(/\n+/)
    .map((line) => line.trim())
    .filter(Boolean);
  const exact = findPlaces(lines, findExact(text));

  return exact.length ? exact : findPlaces(lines, findLoose(text));
}

/** The anchor of the quote that runs from `start` to `end`. */
export function anchorAt(text: string, [start, end]: Span, quote: string): QuoteAnchor {
  const before = toComparable(text.slice(0, start));

  return {
    prefix: before.slice(-CONTEXT),
    suffix: toComparable(text.slice(end)).slice(0, CONTEXT),
    offset: before.length,
    copies: matchQuote(text, quote).length
  };
}

/** The longest run of characters two texts share. A word typed beside the quote moves the run but does not break it. */
function countShared(first: string, second: string) {
  let longest = 0;
  let previous: number[] = [];
  for (let i = 0; i < first.length; i++) {
    const row: number[] = [];
    for (let j = 0; j < second.length; j++) {
      row[j] = first[i] === second[j] ? (previous[j - 1] ?? 0) + 1 : 0;
      longest = Math.max(longest, row[j]);
    }

    previous = row;
  }

  return longest;
}

export interface Placement {
  spans: Span[];
  /** The anchor as it reads now, to replace the stored one as the text around the quote changes. */
  anchor: QuoteAnchor;
}

/**
 * The place a comment is about, or null when it is gone or cannot be told from another: a wrong highlight is worse than none. A comment
 * without an anchor, from before they were kept, takes the first place.
 */
export function placeQuote(text: string, quote: string, anchor: QuoteAnchor | null | undefined): Placement | null {
  const places = matchQuote(text, quote).map((spans) => {
    const found = anchorAt(text, [spans[0][0], spans[spans.length - 1][1]], quote);
    const score = anchor ? countShared(anchor.prefix, found.prefix) + countShared(anchor.suffix, found.suffix) : 0;

    return { spans, anchor: found, score };
  });
  if (!places.length) {
    return null;
  }

  if (!anchor) {
    return places[0];
  }

  const distance = (place: (typeof places)[number]) => Math.abs(place.anchor.offset - anchor.offset);
  const [best] = [...places].sort((first, second) => second.score - first.score || distance(first) - distance(second));
  const isSure = best.score >= (anchor.prefix.length + anchor.suffix.length) * SURE_SHARE;
  // Words that were the only copy can be followed anywhere. One of several is only known by what surrounds it.
  if (!isSure && (anchor.copies > 1 || places.length > 1)) {
    return null;
  }

  return best;
}
