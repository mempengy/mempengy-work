import { Workflow } from 'lucide-preact';
import type { RendererFeature } from '@mempengy/feature-api/renderer';

import { copy as toolCopy } from '@mempengy/shared/features/flow/copy';
import { flow } from '@mempengy/shared/features/flow/shared';
import { FlowActions } from './window/FlowActions';
import { FlowLinkCard } from './window/FlowLinkCard';

export const flowRenderer: RendererFeature = {
  manifest: flow,
  artifactTypes: {
    flow: {
      icon: () => Workflow,
      noun: () => toolCopy.kindNoun,
      load: () => import('./window/FlowEditor').then((module) => ({ default: module.FlowEditor })),
      toolPrefix: 'flow_',
      LinkCard: ({ id, title, className }) => <FlowLinkCard flowId={id} title={title} className={className} />,
      Actions: FlowActions
    }
  },
  claimParts: { node: { label: toolCopy.claims.node, count: toolCopy.claims.nodesCount } },
  toolWords: {
    flow_create: [toolCopy.flow_create.done, toolCopy.flow_create.doing, (arg) => arg('title')],
    flow_update: [toolCopy.flow_update.done, toolCopy.flow_update.doing],
    flow_patch: [toolCopy.flow_patch.done, toolCopy.flow_patch.doing]
  }
};
