import type { RendererFeature } from '@mempengy/feature-api/renderer';
import { copy } from '@mempengy/shared/features/memory/copy';
import { Brain } from 'lucide-preact';
import { memory } from '@mempengy/shared/features/memory/shared';
import { MemorySettings } from './window/MemorySettings';

export const memoryRenderer: RendererFeature = {
  manifest: memory,
  settings: {
    group: 'personalize',
    label: copy.settingsTab.label,
    blurb: copy.settingsTab.blurb,
    icon: Brain,
    Component: MemorySettings
  },
  toolWords: {
    memory_save: [copy.memory_save.done, copy.memory_save.doing],
    memory_forget: [copy.memory_forget.done, copy.memory_forget.doing]
  },
  approvalWords: {
    memory_save: {
      editable: 'note',
      describe: (args) => ({
        title: copy.approval.title,
        hint: copy.approval.hint,
        approve: copy.approval.approve,
        deny: copy.approval.deny,
        hasVisibleEdit: true,
        preview: { kind: 'text', text: typeof args.note === 'string' ? args.note : '' }
      })
    }
  }
};
