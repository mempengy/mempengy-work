import type { RendererFeature } from '@mempengy/feature-api/renderer';
import { copy } from '@mempengy/shared/features/meeting/copy';
import { meeting } from '@mempengy/shared/features/meeting/shared';

export const meetingRenderer: RendererFeature = {
  manifest: meeting,
  toolWords: { meeting_times: [...copy.found] },
  toolViews: { meeting_times: { load: () => import('./MeetingCard') } }
};
