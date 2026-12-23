/** Quotes in the document on screen: its text as one string, and the way from places in that string back to the page. */
import { anchorAt, placeQuote, type Placement, type QuoteAnchor, type Span } from '../../../../shared/quote-anchor';

function readText(root: HTMLElement) {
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

function toRange(nodes: ReturnType<typeof readText>['nodes'], [start, end]: Span): Range {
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

/** Where a comment's words are on screen, one range per line of the quote, and their anchor as it reads now. */
export function findQuote(root: HTMLElement, quote: string, anchor: QuoteAnchor | null): { ranges: Range[]; anchor: Placement['anchor'] } | null {
  const { nodes, text } = readText(root);
  const placement = placeQuote(text, quote, anchor);

  return placement && { ranges: placement.spans.map((span) => toRange(nodes, span)), anchor: placement.anchor };
}

export const rangesFor = (root: HTMLElement, comment: { quote: string; anchor: QuoteAnchor | null }) =>
  findQuote(root, comment.quote, comment.anchor)?.ranges ?? [];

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
