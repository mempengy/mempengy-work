import { Network } from 'lucide-preact';
import type { RendererFeature } from '@/contrib-host/types';
import { CodeGraphSettings } from './CodeGraphSettings';
import { copy } from './copy';
import { codegraph } from './shared';
import { loadEnabled } from './state';

let previewEnabled = false;

export const codegraphRenderer: RendererFeature = {
  manifest: codegraph,
  settings: { label: copy.title, blurb: copy.blurb, icon: Network, Component: CodeGraphSettings },
  toolWords: { codegraph_explore: [...copy.explore, (arg) => arg('query')] },
  start: () => void loadEnabled(),
  preview: {
    isEnabled: () => previewEnabled,
    setEnabled: (on: boolean) => void (previewEnabled = on)
  }
};
