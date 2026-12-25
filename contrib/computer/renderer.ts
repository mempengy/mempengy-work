import type { RendererFeature } from '../../src/renderer/src/contrib-host/types';
import { computer } from './shared';

/** The window's side is still in the core for now; this gives the plain browser tab (the dev preview) a stand-in for the main process. */
export const computerRenderer: RendererFeature = {
  manifest: computer,
  toolWords: {},
  preview: {
    status: () => ({ supported: true, accessibility: true, screen: false }),
    session: () => null,
    showApp: () => undefined,
    openPermission: () => ({ supported: true, accessibility: true, screen: true }),
    mode: () => 'ask',
    setMode: (mode: string) => mode
  }
};
