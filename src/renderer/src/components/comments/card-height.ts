/** The height a card settles at. Its box may still be growing or shrinking towards it, so its contents are what is measured. */
export function restingHeight(card: HTMLElement) {
  const frame = card.firstElementChild as HTMLElement;
  const contents = card.querySelector<HTMLElement>('[data-card-body]')!;
  const style = getComputedStyle(frame);
  const edges = parseFloat(style.paddingTop) + parseFloat(style.paddingBottom) + parseFloat(style.borderTopWidth) + parseFloat(style.borderBottomWidth);

  return contents.offsetHeight + edges;
}
