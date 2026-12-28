import { implement, type FeatureRuntime, type MainFeature } from '@mempengy/feature-api/main';
import { CodeGraphService, loadGraphLib } from './service';
import { codegraph, codegraphContract, DEFAULT_DIR_NAME, isValidDirName, type CodeGraphSettingsState } from '@mempengy/shared/features/codegraph/shared';
import { codegraphTools } from './tools';

interface StoredSettings {
  enabled: boolean;
  dirName: string;
}

export const codegraphMain: MainFeature = {
  manifest: codegraph,
  setup(context) {
    const read = (): StoredSettings => {
      const stored = context.settings.read<StoredSettings>({ enabled: false, dirName: DEFAULT_DIR_NAME });
      const dirName = typeof stored.dirName === 'string' && isValidDirName(stored.dirName) ? stored.dirName.trim() : DEFAULT_DIR_NAME;

      return { enabled: stored.enabled === true, dirName };
    };

    const initialDirName = read().dirName;
    const state = (): CodeGraphSettingsState => {
      const current = read();

      return { ...current, restartRequired: current.dirName !== initialDirName };
    };

    const service = new CodeGraphService(() => loadGraphLib(read().dirName));

    const runtime: FeatureRuntime & { isBusy(): boolean } = {
      // MERGE: `isBusy` is not in FeatureRuntime here yet.
      // Busy while an index is being built.
      isBusy: () => service.isBusy(),
      tools: () => (read().enabled ? codegraphTools(service) : []),
      ipc: implement(codegraphContract, {
        getSettings: state,
        setEnabled: (on) => {
          const enabled = !!on;
          context.settings.write({ ...read(), enabled });
          if (!enabled) {
            void service.releaseAll();
          }

          context.invalidateAgents();
        },
        setDirName: (raw) => {
          const trimmed = String(raw ?? '').trim();
          const dirName = trimmed || DEFAULT_DIR_NAME;
          if (!isValidDirName(dirName)) {
            throw new Error('Folder name cannot contain path separators or "..".');
          }

          context.settings.write({ ...read(), dirName });

          return state();
        }
      }),
      onQuit: () => service.dispose()
    };

    return runtime;
  }
};
