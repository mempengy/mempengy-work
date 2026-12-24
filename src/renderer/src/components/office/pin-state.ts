import { signal } from '@preact/signals';
import type { Point } from '../../../../shared/slide-pin';

/** What the user is doing with comment pucks, shared by the toolbar, the header and the layer over the slide. */

/** The next click on the slide places a comment. */
export const isPlacingPin = signal(false);
/** A spot picked and not yet commented on. */
export const pinDraft = signal<{ slide: number; at: Point } | null>(null);
export const isSlideListHidden = signal(false);

export function togglePlacing() {
  pinDraft.value = null;
  isPlacingPin.value = !isPlacingPin.peek();
}

export function cancelPlacing() {
  pinDraft.value = null;
  isPlacingPin.value = false;
}
