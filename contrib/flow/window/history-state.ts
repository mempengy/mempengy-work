import { signal } from '@preact/signals';
import { usePaneFeature } from '../../../src/renderer/src/components/pane-view';

/** Whether this split pane has the diagram's version history open. */
export const useFlowHistoryOpen = () => usePaneFeature('flow.history', () => signal(false));
