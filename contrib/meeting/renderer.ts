import type { RendererFeature } from '@/contrib-host/types';
import { copy } from './copy';
import { meeting } from './shared';

export const meetingRenderer: RendererFeature = {
  manifest: meeting,
  toolWords: { meeting_times: [...copy.found] },
  toolViews: { meeting_times: { load: () => import('./MeetingCard') } }
};
