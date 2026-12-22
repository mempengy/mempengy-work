import { copy } from '../../../../themes/active';

/** Comments on a presentation are anchored by the slide, as the user counts them: `Slide 3`. The agent reads the same text. */
const SLIDES = "[data-testid='pptx-worker-editor'] button[data-slide-id]";

export const slideQuote = (slideNumber: number) => copy.editor.slides.slideN(slideNumber);

/** The slide being shown, read back from the editor's slide list, which marks the current one. */
export function currentSlide(): string {
  const all = [...document.querySelectorAll<HTMLElement>(SLIDES)];
  const i = all.findIndex((button) => button.getAttribute('aria-current') === 'page');

  return i >= 0 ? slideQuote(i + 1) : '';
}

/** Shows the slide a quote names. */
export function goToSlide(quote: string): void {
  const slideNumber = Number(/^Slide (\d+)/.exec(quote.trim())?.[1]);
  if (slideNumber) {
    [...document.querySelectorAll<HTMLElement>(SLIDES)][slideNumber - 1]?.click();
  }
}

/** Where the user is in a deck, to come back to after it is opened again. */
export interface SlidePlace {
  /** 1-based, as the editor takes it. */
  number: number;
  /** The slide's own id in the file, which stays when slides are added or removed around it. */
  key: string;
}

const slideKey = (button: HTMLElement) => button.dataset['slideId']?.split(':').pop() ?? '';

export function slidePlace(): SlidePlace | undefined {
  const all = [...document.querySelectorAll<HTMLElement>(SLIDES)];
  const i = all.findIndex((button) => button.getAttribute('aria-current') === 'page');

  return i >= 0 ? { number: i + 1, key: slideKey(all[i]) } : undefined;
}

/** The number that slide has now. Falls back to the old number when it is gone. */
export function slideNumberOf(place: SlidePlace): number {
  const i = [...document.querySelectorAll<HTMLElement>(SLIDES)].findIndex((button) => slideKey(button) === place.key);

  return i >= 0 ? i + 1 : place.number;
}
