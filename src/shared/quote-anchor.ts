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

/** Every place the quote stands. A quote of several lines is one place: its first line, then the following ones after it. */
export function matchQuote(text: string, quote: string): Span[][] {
  const lines = quote
    .split(/\n+/)
    .map((line) => line.trim())
    .filter(Boolean);
  const first = lines.findIndex((line) => text.includes(line));
  if (first < 0) {
    return [];
  }

  const [lead, ...rest] = lines.slice(first);
  const places: Span[][] = [];
  for (let at = text.indexOf(lead); at >= 0; at = text.indexOf(lead, at + 1)) {
    const spans: Span[] = [[at, at + lead.length]];
    let end = at + lead.length;
    for (const line of rest) {
      const next = text.indexOf(line, end);
      if (next >= 0) {
        end = next + line.length;
        spans.push([next, end]);
      }
    }

    places.push(spans);
  }

  return places;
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
