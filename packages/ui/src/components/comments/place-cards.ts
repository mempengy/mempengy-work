/** A card to place: how far down its passage is, and how tall it is. */
export interface Card {
  anchor: number;
  height: number;
}

export const CARD_GAP = 8;
/** The room kept above the highest card and under the lowest (px), so that neither touches the edge of the pane. */
export const EDGE_GAP = 16;

/**
 * Where each card goes, for cards in the order of their passages: level with its passage, or pushed down so that none overlap.
 * The selected card (-1 for none) is level with its passage, and the ones above it move up to make room.
 */
export function placeCards(cards: Card[], selected: number): number[] {
  const tops = cards.map((card) => card.anchor);
  const start = Math.max(selected, 0);
  for (let i = start + 1; i < cards.length; i++) {
    tops[i] = Math.max(cards[i].anchor, tops[i - 1] + cards[i - 1].height + CARD_GAP);
  }

  for (let i = start - 1; i >= 0; i--) {
    tops[i] = Math.min(cards[i].anchor, tops[i + 1] - cards[i].height - CARD_GAP);
  }

  // Nothing goes higher than this: above the top of the document it could not be scrolled to.
  let lowest = EDGE_GAP;

  return tops.map((top, i) => {
    const placed = Math.max(top, lowest);
    lowest = placed + cards[i].height + CARD_GAP;

    return placed;
  });
}
