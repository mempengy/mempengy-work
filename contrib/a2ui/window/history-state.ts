import { signal } from '@preact/signals';
import { usePaneFeature } from '../../../src/renderer/src/components/pane-view';

/** Whether this split pane has the surface's version history open. */
export const useA2uiHistoryOpen = () => usePaneFeature('a2ui.history', () => signal(false));
