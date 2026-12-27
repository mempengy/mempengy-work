import type { RendererFeature } from '../../src/feature-api/renderer';
import { copy } from './copy';
import { meeting } from './shared';

export const meetingRenderer: RendererFeature = {
  manifest: meeting,
  toolWords: { meeting_times: [...copy.found] },
  toolViews: { meeting_times: { load: () => import('./MeetingCard') } }
};
