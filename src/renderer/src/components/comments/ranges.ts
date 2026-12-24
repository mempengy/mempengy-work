/** Quotes in the document on screen: its text as one string, and the way from places in that string back to the page. */
import { followQuotes } from '../../../../shared/follow-quote';
import { anchorAt, placeQuote, type Placement, type QuoteAnchor, type Span } from '../../../../shared/quote-anchor';

function walkText(root: HTMLElement) {
  const nodes: { node: Text; start: number }[] = [];
  let text = '';
  // Text about the document, such as its author line, is not part of what can be quoted.
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode: (node) => (node.parentElement?.closest('[data-unquotable]') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT)
  });
  for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
    nodes.push({ node, start: text.length });
    text += node.data;
  }

  return { nodes, text };
}

/** What was last read from each page, for as long as it does not change. */
type Reading = { changes: MutationObserver; content?: ReturnType<typeof walkText> };
const readings = new WeakMap<HTMLElement, Reading>();

/** The page's text, read once for all the comments on it: a long document takes a while to walk. */
function readText(root: HTMLElement) {
  let reading = readings.get(root);
  if (!reading) {
    const created: Reading = { changes: new MutationObserver(() => (created.content = undefined)) };
    created.changes.observe(root, { childList: true, subtree: true, characterData: true });
    readings.set(root, created);
    reading = created;
  }

  // An edit made just before this has not been reported to the observer yet, so it is asked for.
  if (reading.changes.takeRecords().length) {
    reading.content = undefined;
  }

  reading.content ??= walkText(root);

  return reading.content;
}

function toRange(nodes: ReturnType<typeof walkText>['nodes'], [start, end]: Span): Range {
  const at = (offset: number) => {
    const found = nodes.filter((entry) => offset >= entry.start).pop()!;

    return { node: found.node, offset: offset - found.start };
  };

  const first = at(start);
  const last = at(end - 1);
  const range = document.createRange();
  range.setStart(first.node, first.offset);
  range.setEnd(last.node, last.offset + 1);

  return range;
}

/** Where one comment was found, and on what words: not its own quote, once typing has changed them. */
interface Found {
  quote: string;
  placement: Placement | null;
  /** It was followed through an edit that is not saved yet. */
  isFollowed: boolean;
  /** Asked for since the text last changed: what nothing asks for is not carried on. */
  isWanted: boolean;
}

/** Where each comment was found in the last text searched: a click or a keystroke asks about every one, again and again. */
let searched = { page: '', text: '', found: new Map<string, Found>() };

/** Carries the comments that were on words of the old text to where those words are now, comparing the two texts once. */
function carryOver(before: Map<string, Found>, from: string, to: string) {
  const entries = [...before].filter(([, entry]) => entry.isWanted && entry.placement);
  const outcomes = followQuotes(
    from,
    to,
    entries.map(([, entry]) => ({ quote: entry.quote, anchor: entry.placement!.anchor }))
  );
  const carried = new Map<string, Found>();
  entries.forEach(([key, entry], i) => {
    const outcome = outcomes[i];
    if (outcome === 'lost') {
      return;
    }

    const quote = outcome?.quote ?? entry.quote;
    const placement = placeQuote(to, quote, outcome?.anchor ?? entry.placement!.anchor);
    if (placement) {
      carried.set(key, { quote, placement, isFollowed: entry.isFollowed || quote !== entry.quote, isWanted: false });
    }
  });

  return carried;
}

/** The place of a comment in the text of a page. While the page is being typed in, the words are followed rather than looked for. */
function findIn(page: string, text: string, quote: string, anchor: QuoteAnchor | null): Found {
  if (searched.page !== page || searched.text !== text) {
    const found = searched.page === page ? carryOver(searched.found, searched.text, text) : new Map<string, Found>();
    searched = { page, text, found };
  }

  const key = JSON.stringify([quote, anchor]);
  let entry = searched.found.get(key);
  if (!entry) {
    entry = { quote, placement: placeQuote(text, quote, anchor), isFollowed: false, isWanted: true };
    searched.found.set(key, entry);
  }

  entry.isWanted = true;

  return entry;
}

/** Where a comment's words are on screen, one range per line of the quote, and their anchor as it reads now. */
export function findQuote(root: HTMLElement, quote: string, anchor: QuoteAnchor | null) {
  const { nodes, text } = readText(root);
  const { placement, isFollowed } = findIn(root.dataset.shownDoc ?? '', text, quote, anchor);

  return placement && { ranges: placement.spans.map((span) => toRange(nodes, span)), anchor: placement.anchor, isFollowed };
}

export const rangesFor = (root: HTMLElement, comment: { quote: string; anchor: QuoteAnchor | null }) =>
  findQuote(root, comment.quote, comment.anchor)?.ranges ?? [];

export interface QuoteContext {
  before: string;
  after: string;
}

const CONTEXT_LENGTH = 30;

/** A few whole words on either side of a quote, from the paragraph it is in. */
export function contextOf(ranges: Range[]): QuoteContext | undefined {
  const [first, last] = [ranges[0], ranges[ranges.length - 1]];
  const blockOf = (node: Node) => node.parentElement?.closest('p, li, h1, h2, h3, h4, h5, h6, td, th, blockquote');
  const startBlock = first && blockOf(first.startContainer);
  const endBlock = last && blockOf(last.endContainer);
  if (!startBlock || !endBlock) {
    return;
  }

  const lead = document.createRange();
  lead.setStart(startBlock, 0);
  lead.setEnd(first.startContainer, first.startOffset);
  const tail = document.createRange();
  tail.setStart(last.endContainer, last.endOffset);
  tail.setEnd(endBlock, endBlock.childNodes.length);
  const before = lead.toString();
  const after = tail.toString();

  return {
    before: before.length > CONTEXT_LENGTH ? `…${before.slice(-CONTEXT_LENGTH).replace(/^\S*/, '')}` : before,
    after: after.length > CONTEXT_LENGTH ? `${after.slice(0, CONTEXT_LENGTH).replace(/\S*$/, '')}…` : after
  };
}

/** The anchor of the text the user selected. */
export function anchorOfRange(root: HTMLElement, range: Range, quote: string): QuoteAnchor | undefined {
  const { nodes, text } = readText(root);
  const inside = nodes.filter((entry) => range.intersectsNode(entry.node));
  if (!inside.length) {
    return;
  }

  const first = inside[0];
  const last = inside[inside.length - 1];
  const start = first.start + (first.node === range.startContainer ? range.startOffset : 0);
  const end = last.start + (last.node === range.endContainer ? range.endOffset : last.node.data.length);

  return anchorAt(text, [start, end], quote);
}
