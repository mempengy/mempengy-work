/** Longer than the fade in index.html, so the splash is gone from sight before it is removed. */
const FADE_MS = 160;

const element = () => document.getElementById('splash');

/** The splash covers the app: shortcuts do nothing yet. */
export const splashUp = () => !!element() && !element()!.classList.contains('done');

/** Fades the splash (it is in index.html) once what the app loaded has been drawn underneath. The app can be used from the start of the fade; `uncovered` runs then. */
export function finishSplash(uncovered: () => void) {
  const splash = element();
  if (!splash || !splashUp()) {
    return;
  }

  requestAnimationFrame(() => {
    if (!splashUp()) {
      return;
    }

    splash.classList.add('done');
    document.getElementById('app')!.inert = false;
    uncovered();
    setTimeout(() => splash.remove(), FADE_MS);
  });
}
