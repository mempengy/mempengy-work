import { LayoutGrid } from 'lucide-preact';
import type { RendererFeature } from '../../src/renderer/src/contrib-host/types';
import { copy } from '../../src/themes/active';
import { a2ui } from './shared';
import { A2uiActions } from './window/A2uiActions';
import { A2UILinkCard } from './window/A2UILinkCard';

export const a2uiRenderer: RendererFeature = {
  manifest: a2ui,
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
    a2ui_create: [copy.chat.tools.a2ui_create.done, copy.chat.tools.a2ui_create.doing, (arg) => arg('title')],
    a2ui_update: [copy.chat.tools.a2ui_update.done, copy.chat.tools.a2ui_update.doing],
    a2ui_show: [copy.chat.tools.a2ui_show.done, copy.chat.tools.a2ui_show.doing]
  }
};
