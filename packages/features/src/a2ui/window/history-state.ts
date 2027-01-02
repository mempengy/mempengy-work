import { signal } from '@preact/signals-react';
import { usePaneFeature } from '@mempengy/feature-api/renderer';

/** Whether this split pane has the surface's version history open. */
export const useA2uiHistoryOpen = () => usePaneFeature('a2ui.history', () => signal(false));
