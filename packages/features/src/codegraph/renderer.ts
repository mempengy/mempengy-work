import { Network } from 'lucide-preact';
import { type RendererFeature } from '@mempengy/feature-api/renderer';
import { CodeGraphSettings } from './CodeGraphSettings';
import { copy } from '@mempengy/shared/features/codegraph/copy';
import { codegraph, DEFAULT_DIR_NAME } from '@mempengy/shared/features/codegraph/shared';
import { codegraphSettings, setEnabled } from './state';

let previewEnabled = false;
let previewDirName = DEFAULT_DIR_NAME;

export const codegraphRenderer: RendererFeature = {
  manifest: codegraph,
  experimental: {
    icon: Network,
    title: copy.title,
    body: () => copy.enableDetail,
    enabled: (placeId) => codegraphSettings.read(placeId).enabled,
    setEnabled
  },
  settings: { label: copy.title, blurb: copy.blurb, icon: Network, Component: CodeGraphSettings },
  toolWords: { codegraph_explore: [...copy.explore, (arg) => arg('query')] },
  start: () => void codegraphSettings.start(),
  preview: {
    getSettings: () => ({ enabled: previewEnabled, dirName: previewDirName, restartRequired: previewDirName !== DEFAULT_DIR_NAME }),
    setEnabled: (on: boolean) => void (previewEnabled = on),
    setDirName: (next: string) => {
      previewDirName = next.trim() || DEFAULT_DIR_NAME;

      return { enabled: previewEnabled, dirName: previewDirName, restartRequired: previewDirName !== DEFAULT_DIR_NAME };
    }
  }
};
