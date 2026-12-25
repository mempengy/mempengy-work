import { Workflow } from 'lucide-preact';
import type { RendererFeature } from '../../src/renderer/src/contrib-host/types';
import { copy } from '../../src/themes/active';
import { copy as toolCopy } from './copy';
import { flow } from './shared';
import { FlowActions } from './window/FlowActions';
import { FlowLinkCard } from './window/FlowLinkCard';

export const flowRenderer: RendererFeature = {
  manifest: flow,
  artifactTypes: {
    flow: {
      icon: () => Workflow,
      noun: () => copy.editor.kind.flow,
      load: () => import('./window/FlowEditor').then((module) => ({ default: module.FlowEditor })),
      toolPrefix: 'flow_',
      LinkCard: ({ id, title, className }) => <FlowLinkCard flowId={id} title={title} className={className} />,
      Actions: FlowActions
    }
  },
  toolWords: {
    flow_create: [toolCopy.flow_create.done, toolCopy.flow_create.doing, (arg) => arg('title')],
    flow_update: [toolCopy.flow_update.done, toolCopy.flow_update.doing],
    flow_patch: [toolCopy.flow_patch.done, toolCopy.flow_patch.doing]
  }
};
