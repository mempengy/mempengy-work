import { decodePlaceId } from '../../shared/place-id';

/** Execution surface hosting the current renderer window. */
export type RenderSurface = 'electron' | 'web' | 'preview';

/** Returns whether the renderer is hosted by Electron, `mempengy-server` in a browser, or static dev preview. */
export function renderSurface(): RenderSurface {
  if (typeof window === 'undefined' || !window.pengy) {
    return 'preview';
  }

  return window.pengy.surface;
}

/** True only inside Electron, where the main process intercepts `getDisplayMedia` for silent tab and window capture. */
export function supportsNativeCapture(id?: string | null): boolean {
  return renderSurface() === 'electron' && !decodePlaceId(id ?? '');
}
