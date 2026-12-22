import { implement, type MainFeature } from '../../src/main/contrib-host/types';
import { CodeGraphService } from './service';
import { codegraph, codegraphContract } from './shared';
import { codegraphTools } from './tools';

export const codegraphMain: MainFeature = {
  manifest: codegraph,
  setup(context) {
    const service = new CodeGraphService();
    const isEnabled = () => context.settings.read({ enabled: false }).enabled;

    return {
      tools: () => (isEnabled() ? codegraphTools(service) : []),
      ipc: implement(codegraphContract, {
        isEnabled,
        setEnabled: (on) => {
          const enabled = !!on;
          context.settings.write({ enabled });
          if (!enabled) {
            service.dispose();
          }

          context.invalidateAgents();
        }
      }),
      onQuit: () => service.dispose()
    };
  }
};
