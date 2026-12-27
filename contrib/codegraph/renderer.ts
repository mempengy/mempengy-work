import { effect } from '@preact/signals';
import { Network } from 'lucide-preact';
import { currentPlace, type RendererFeature } from '../../src/feature-api/renderer';
import { CodeGraphSettings } from './CodeGraphSettings';
import { copy } from './copy';
import { codegraph, DEFAULT_DIR_NAME } from './shared';
import { enabled, loadSettings, setEnabled } from './state';

let previewEnabled = false;
let previewDirName = DEFAULT_DIR_NAME;

export const codegraphRenderer: RendererFeature = {
  manifest: codegraph,
  experimental: {
    icon: Network,
    title: copy.title,
    body: () => copy.enableDetail,
    enabled: () => enabled.value,
    setEnabled
  },
  settings: { label: copy.title, blurb: copy.blurb, icon: Network, Component: CodeGraphSettings },
  toolWords: { codegraph_explore: [...copy.explore, (arg) => arg('query')] },
  start: () => {
    effect(() => {
      void currentPlace.value;
      void loadSettings();
    });
  },
  preview: {
    getSettings: () => ({ enabled: previewEnabled, dirName: previewDirName, restartRequired: previewDirName !== DEFAULT_DIR_NAME }),
    setEnabled: (on: boolean) => void (previewEnabled = on),
    setDirName: (next: string) => {
      previewDirName = next.trim() || DEFAULT_DIR_NAME;

      return { enabled: previewEnabled, dirName: previewDirName, restartRequired: previewDirName !== DEFAULT_DIR_NAME };
    }
  }
};
