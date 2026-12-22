import { NotebookPen } from 'lucide-preact';
import type { RendererFeature } from '@/contrib-host/types';
import { copy } from './copy';
import { ScratchpadActions } from './ScratchpadActions';
import { ScratchpadSettings } from './ScratchpadSettings';
import { scratchpad } from './shared';
import { enabled, loadEnabled } from './state';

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
      inMenu: () => enabled.value
    }
  ],
  settings: { label: copy.title, blurb: copy.blurb, icon: NotebookPen, Component: ScratchpadSettings },
  toolWords: { scratchpad_read: [...copy.read], scratchpad_write: [...copy.wrote] },
  start: () => void loadEnabled(),
  preview: {
    isEnabled: () => previewEnabled,
    setEnabled: (on: boolean) => void (previewEnabled = on),
    read: (threadId: string) => previewNotes.get(threadId) ?? '',
    write: (threadId: string, text: string) => void previewNotes.set(threadId, text)
  }
};
