import { implement, implementPart, type FeatureContext, type MainFeature } from '@mempengy/feature-api/main';
import { CodeGraphService, loadGraphLib } from './service';
import { codegraph, codegraphContract, DEFAULT_DIR_NAME, isValidDirName, type CodeGraphSettingsState } from '@mempengy/shared/features/codegraph/shared';
import { codegraphTools } from './tools';

interface StoredSettings {
  enabled: boolean;
  dirName: string;
}

/** The settings and what a window does with them. `changed` is told whether the feature is on after a switch. */
function codegraphSettings(context: Pick<FeatureContext, 'settings'>) {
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

  const handlers = (switched: (isEnabled: boolean) => void) => ({
    getSettings: state,
    setEnabled: (on: boolean) => {
      const enabled = !!on;
      context.settings.write({ ...read(), enabled });
      switched(enabled);
    },
    setDirName: (raw: string) => {
      const trimmed = String(raw ?? '').trim();
      const dirName = trimmed || DEFAULT_DIR_NAME;
      if (!isValidDirName(dirName)) {
        throw new Error('Folder name cannot contain path separators or "..".');
      }

      context.settings.write({ ...read(), dirName });

      return state();
    }
  });

  return { read, handlers };
}

export const codegraphMain: MainFeature = {
  manifest: codegraph,
  controlSetup: (context) => ({
    ipc: implementPart(
      codegraphContract,
      codegraphSettings(context).handlers(() => undefined)
    )
  }),
  setup(context) {
    const { read, handlers } = codegraphSettings(context);
    const service = new CodeGraphService(() => loadGraphLib(read().dirName));
    const stopWatching =
      context.settings.onChange?.(() => {
        if (!read().enabled) {
          void service.releaseAll();
        }
      }) ?? (() => undefined);

    return {
      // Busy while an index is being built.
      isBusy: () => service.isBusy(),
      tools: () => (read().enabled ? codegraphTools(service) : []),
      ipc: implement(
        codegraphContract,
        // An index of a feature that was just switched off is let go.
        handlers((enabled) => {
          if (!enabled) {
            void service.releaseAll();
          }

          context.invalidateAgents();
        })
      ),
      onQuit: () => {
        stopWatching();

        return service.dispose();
      }
    };
  }
};
