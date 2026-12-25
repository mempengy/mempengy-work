import { Monitor } from 'lucide-preact';
import type { RendererFeature } from '../../src/renderer/src/contrib-host/types';
import { copy } from '../../src/themes/active';
import { html } from './shared';
import { HtmlActions } from './window/HtmlActions';
import { HtmlLinkCard } from './window/HtmlLinkCard';

export const htmlRenderer: RendererFeature = {
  manifest: html,
  artifactTypes: {
    html: {
      icon: () => Monitor,
      noun: () => copy.editor.kind.canvas,
      load: () => import('./window/HtmlPreview').then((module) => ({ default: module.HtmlPreview })),
      toolPrefix: 'html_',
      LinkCard: ({ id, title, className }) => <HtmlLinkCard htmlId={id} title={title} className={className} />,
      Actions: HtmlActions
    }
  },
  toolWords: {
    html_create: [copy.chat.tools.html_create.done, copy.chat.tools.html_create.doing, (arg) => arg('title')],
    html_update: [copy.chat.tools.html_update.done, copy.chat.tools.html_update.doing]
  }
};
