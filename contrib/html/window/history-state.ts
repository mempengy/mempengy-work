import { signal } from '@preact/signals';
import { usePaneFeature } from '../../../src/feature-api/renderer';

/** Whether this split pane has the canvas's version history open. */
export const useHtmlHistoryOpen = () => usePaneFeature('html.history', () => signal(false));
