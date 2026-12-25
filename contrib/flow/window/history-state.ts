import { signal } from '@preact/signals';
import { usePaneFeature } from '../../../src/feature-api/renderer';

/** Whether this split pane has the diagram's version history open. */
export const useFlowHistoryOpen = () => usePaneFeature('flow.history', () => signal(false));
