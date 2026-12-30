import { signal } from '@preact/signals-react';
import { usePaneFeature } from '@mempengy/feature-api/renderer';
import type { Point } from '@mempengy/shared/features/office/common/slide-pin';

/** What the user is doing with comment pucks, shared by the toolbar, the header and the layer over the slide of one split pane. */
export function createPinState() {
  /** The next click on the slide places a comment. */
  const isPlacingPin = signal(false);
  /** A spot picked and not yet commented on. */
  const pinDraft = signal<{ slide: number; at: Point } | null>(null);
  const isSlideListHidden = signal(false);

  const togglePlacing = () => {
    pinDraft.value = null;
    isPlacingPin.value = !isPlacingPin.peek();
  };

  const cancelPlacing = () => {
    pinDraft.value = null;
    isPlacingPin.value = false;
  };

  return { isPlacingPin, pinDraft, isSlideListHidden, togglePlacing, cancelPlacing };
}

/** The comment pins of this split pane. */
export const usePinState = () => usePaneFeature('office.pins', createPinState);
