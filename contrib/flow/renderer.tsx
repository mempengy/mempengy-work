import { Workflow } from 'lucide-preact';
import type { RendererFeature } from '../../src/renderer/src/contrib-host/types';
import { copy } from '../../src/themes/active';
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
    flow_create: [copy.chat.tools.flow_create.done, copy.chat.tools.flow_create.doing, (arg) => arg('title')],
    flow_update: [copy.chat.tools.flow_update.done, copy.chat.tools.flow_update.doing],
    flow_patch: [copy.chat.tools.flow_patch.done, copy.chat.tools.flow_patch.doing]
  }
};
