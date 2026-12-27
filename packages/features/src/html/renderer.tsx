import { Monitor } from 'lucide-preact';
import type { RendererFeature } from '@mempengy/feature-api/renderer';

import { copy as toolCopy } from '@mempengy/shared/features/html/copy';
import { html } from '@mempengy/shared/features/html/shared';
import { HtmlActions } from './window/HtmlActions';
import { HtmlLinkCard } from './window/HtmlLinkCard';

export const htmlRenderer: RendererFeature = {
  manifest: html,
  artifactTypes: {
    html: {
      icon: () => Monitor,
      noun: () => toolCopy.kindNoun,
      load: () => import('./window/HtmlPreview').then((module) => ({ default: module.HtmlPreview })),
      toolPrefix: 'html_',
      LinkCard: ({ id, title, className }) => <HtmlLinkCard htmlId={id} title={title} className={className} />,
      Actions: HtmlActions
    }
  },
  toolWords: {
    html_create: [toolCopy.html_create.done, toolCopy.html_create.doing, (arg) => arg('title')],
    html_update: [toolCopy.html_update.done, toolCopy.html_update.doing]
  }
};
