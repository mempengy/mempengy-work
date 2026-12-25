import { LayoutGrid } from 'lucide-preact';
import type { RendererFeature } from '../../src/renderer/src/contrib-host/types';
import { copy } from '../../src/themes/active';
import { fillChatSlots } from '../../src/renderer/src/chat-slots';
import { copy as toolCopy } from './copy';
import { a2ui } from './shared';
import { A2UISurfaceView } from './window/A2UISurfaceView';
import { A2uiActions } from './window/A2uiActions';
import { A2UILinkCard } from './window/A2UILinkCard';

export const a2uiRenderer: RendererFeature = {
  manifest: a2ui,
  start() {
    // `a2ui_show` puts a small visual in the chat reply: the core keeps the block and this draws it.
    fillChatSlots({ chatViews: { a2ui: ({ payload }) => <A2UISurfaceView code={payload} className="overflow-auto rounded-lg border bg-card p-4" /> } });
  },
  artifactTypes: {
    a2ui: {
      icon: () => LayoutGrid,
      noun: () => copy.editor.kind.visual,
      listNoun: () => copy.editor.kind.visualArtifact,
      load: () => import('./window/A2UIEditor').then((module) => ({ default: module.A2UIEditor })),
      toolPrefix: 'a2ui_',
      LinkCard: ({ id, title, className }) => <A2UILinkCard a2uiId={id} title={title} className={className} />,
      Actions: A2uiActions
    }
  },
  toolWords: {
    a2ui_create: [toolCopy.a2ui_create.done, toolCopy.a2ui_create.doing, (arg) => arg('title')],
    a2ui_update: [toolCopy.a2ui_update.done, toolCopy.a2ui_update.doing],
    a2ui_show: [toolCopy.a2ui_show.done, toolCopy.a2ui_show.doing]
  }
};
