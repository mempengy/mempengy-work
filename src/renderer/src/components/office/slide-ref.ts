/** Comments on a presentation are anchored by the slide, as the user counts them: `Slide 3`. The agent reads the same text. */
const SLIDES = "[data-testid='pptx-worker-editor'] button[data-slide-id]"

export const slideQuote = (n: number) => `Slide ${n}`

/** The slide being shown, read back from the editor's slide list, which marks the current one. */
export function currentSlide(): string {
  const all = [...document.querySelectorAll<HTMLElement>(SLIDES)]
  const i = all.findIndex((b) => b.getAttribute('aria-current') === 'page')
  return i >= 0 ? slideQuote(i + 1) : ''
}

/** Shows the slide a quote names. */
export function goToSlide(quote: string): void {
  const n = Number(/^Slide (\d+)/.exec(quote.trim())?.[1])
  if (n) [...document.querySelectorAll<HTMLElement>(SLIDES)][n - 1]?.click()
}
