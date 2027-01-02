import { signal } from '@preact/signals-react';
import { usePaneFeature } from '@mempengy/feature-api/renderer';

/** Whether this split pane has the diagram's version history open. */
export const useFlowHistoryOpen = () => usePaneFeature('flow.history', () => signal(false));
