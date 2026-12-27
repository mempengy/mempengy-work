import { contribClient, featureSettings } from '@mempengy/feature-api/renderer';
import { scratchpadContract } from '@mempengy/shared/features/scratchpad/shared';

export const api = contribClient(scratchpadContract);
const client = (placeId: string | null) => contribClient(scratchpadContract, placeId);

export const enabled = featureSettings(false, (placeId) => client(placeId).isEnabled());
export const setEnabled = (on: boolean, placeId: string | null) =>
  enabled.update(
    placeId,
    client(placeId)
      .setEnabled(on)
      .then(() => on)
  );
