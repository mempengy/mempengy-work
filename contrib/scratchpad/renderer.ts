import { effect } from '@preact/signals';
import { NotebookPen } from 'lucide-preact';
import { currentPlace, type RendererFeature } from '../../src/feature-api/renderer';
import { copy } from './copy';
import { ScratchpadActions } from './ScratchpadActions';
import { scratchpad } from './shared';
import { enabled, loadEnabled, setEnabled } from './state';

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
  experimental: {
    icon: NotebookPen,
    title: copy.title,
    body: () => copy.enableDetail,
    enabled: () => enabled.value,
    setEnabled
  },
  toolWords: { scratchpad_read: [...copy.read], scratchpad_write: [...copy.wrote] },
  start: () => {
    effect(() => {
      void currentPlace.value;
      void loadEnabled();
    });
  },
  preview: {
    isEnabled: () => previewEnabled,
    setEnabled: (on: boolean) => void (previewEnabled = on),
    read: (threadId: string) => previewNotes.get(threadId) ?? '',
    write: (threadId: string, text: string) => void previewNotes.set(threadId, text)
  }
};
