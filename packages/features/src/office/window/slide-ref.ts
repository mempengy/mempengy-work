import { copy as officeCopy } from '@mempengy/shared/features/office/copy';

/** Comments on a presentation are anchored by the slide, as the user counts them: `Slide 3`. The agent reads the same text. */
const SLIDES = "[data-testid='pptx-worker-editor'] button[data-slide-id]";

export const slideQuote = (slideNumber: number) => officeCopy.slides.slideN(slideNumber);

/** The slide being shown, read back from the editor's slide list, which marks the current one. */
export function currentSlide(root: ParentNode): string {
  const all = [...root.querySelectorAll<HTMLElement>(SLIDES)];
  const i = all.findIndex((button) => button.getAttribute('aria-current') === 'page');

  return i >= 0 ? slideQuote(i + 1) : '';
}

/** Shows the slide a quote names. */
export function goToSlide(root: ParentNode, quote: string): void {
  const slideNumber = Number(/^Slide (\d+)/.exec(quote.trim())?.[1]);
  if (slideNumber) {
    [...root.querySelectorAll<HTMLElement>(SLIDES)][slideNumber - 1]?.click();
  }
}

/** Where the user is in a deck, to come back to after it is opened again. */
export interface SlidePlace {
  /** 1-based, as the editor takes it. */
  number: number;
  /** The slide's own id in the file, which stays when slides are added or removed around it. */
  key: string;
  /** How far the slide list is scrolled. It runs down the side, or along the bottom in a narrow pane. */
  listScroll: { top: number; left: number };
}

const slideKey = (button: HTMLElement) => button.dataset['slideId']?.split(':').pop() ?? '';

/** The scrolling box around one editor's slide list, when the list is long enough to scroll. */
function slideList(root: ParentNode): HTMLElement | null {
  let element = root.querySelector<HTMLElement>(SLIDES)?.parentElement ?? null;
  while (element && element !== root && element.scrollHeight <= element.clientHeight && element.scrollWidth <= element.clientWidth) {
    element = element.parentElement;
  }

  return element === root ? null : element;
}

/** Where the user is in the deck on screen. While a newer file loads behind it, the one on screen comes first in the document. */
export function slidePlace(root: ParentNode): SlidePlace | undefined {
  const all = [...root.querySelectorAll<HTMLElement>(SLIDES)];
  const i = all.findIndex((button) => button.getAttribute('aria-current') === 'page');

  if (i < 0) {
    return undefined;
  }

  const list = slideList(root);

  return { number: i + 1, key: slideKey(all[i]), listScroll: { top: list?.scrollTop ?? 0, left: list?.scrollLeft ?? 0 } };
}

export function scrollSlideList(root: ParentNode, to: SlidePlace['listScroll']): void {
  slideList(root)?.scrollTo(to);
}

/** The number that slide has now in one editor. Falls back to the old number when it is gone. */
export function slideNumberOf(place: SlidePlace, root: ParentNode): number {
  const i = [...root.querySelectorAll<HTMLElement>(SLIDES)].findIndex((button) => slideKey(button) === place.key);

  return i >= 0 ? i + 1 : place.number;
}
