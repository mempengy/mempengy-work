import type { RendererFeature } from '../../src/feature-api/renderer';
import { copy } from './copy';
import { memory } from './shared';

export const memoryRenderer: RendererFeature = {
  manifest: memory,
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
