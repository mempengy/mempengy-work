import { contribClient, featureSettings } from '@mempengy/feature-api/renderer';
import { codegraphContract, DEFAULT_DIR_NAME } from '@mempengy/shared/features/codegraph/shared';

const client = (placeId: string | null) => contribClient(codegraphContract, placeId);

export const codegraphSettings = featureSettings({ enabled: false, dirName: DEFAULT_DIR_NAME, restartRequired: false }, (placeId) =>
  client(placeId).getSettings()
);

export async function setEnabled(enabled: boolean, placeId: string | null) {
  await codegraphSettings.update(
    placeId,
    client(placeId)
      .setEnabled(enabled)
      .then(() => ({ ...codegraphSettings.read(placeId), enabled }))
  );
}

export const setDirName = (dirName: string, placeId: string | null) => codegraphSettings.update(placeId, client(placeId).setDirName(dirName));
