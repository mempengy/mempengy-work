import { NotebookPen } from 'lucide-preact';
import { type RendererFeature } from '@mempengy/feature-api/renderer';
import { copy } from '@mempengy/shared/features/scratchpad/copy';
import { ScratchpadActions } from './ScratchpadActions';
import { scratchpad } from '@mempengy/shared/features/scratchpad/shared';
import { enabled, setEnabled } from './state';

const previewNotes = new Map<string, string>();
let previewEnabled = false;

export const scratchpadRenderer: RendererFeature = {
  manifest: scratchpad,
  tabs: [
    {
      kind: 'contrib:scratchpad',
      meta: () => ({ icon: NotebookPen, fallback: copy.title }),
      label: () => copy.title,
      busy: (_, run) => run.toolRunning('scratchpad_'),
      load: () => import('./ScratchpadTab'),
      Actions: ScratchpadActions,
      inMenu: () => enabled.read()
    }
  ],
  experimental: {
    icon: NotebookPen,
    title: copy.title,
    body: () => copy.enableDetail,
    enabled: (placeId) => enabled.read(placeId),
    setEnabled
  },
  toolWords: { scratchpad_read: [...copy.read], scratchpad_write: [...copy.wrote] },
  start: () => void enabled.start(),
  preview: {
    isEnabled: () => previewEnabled,
    setEnabled: (on: boolean) => void (previewEnabled = on),
    read: (threadId: string) => previewNotes.get(threadId) ?? '',
    write: (threadId: string, text: string) => void previewNotes.set(threadId, text)
  }
};
