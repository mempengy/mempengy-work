import { tool } from 'langchain';
import { z } from 'zod';
import { safe } from '@mempengy/feature-api/main';
import type { MainFeature } from '@mempengy/feature-api/main';
import { meeting } from '@mempengy/shared/features/meeting/shared';
import { meetingTimes } from './times';

export const meetingMain: MainFeature = {
  manifest: meeting,
  setup: () => ({
    tools: () => [
      tool(
        safe(({ date, places }: { date: string; places: { name: string; zone: string }[] }) => JSON.stringify(meetingTimes(date, places))),
        {
          name: 'meeting_times',
          description: 'Find hours that are working time in several places. The user sees the result as a chart, so do not repeat every hour in your answer.',
          schema: z.object({
            date: z
              .string()
              .regex(/^\d{4}-\d{2}-\d{2}$/)
              .describe('The day in the first place, as YYYY-MM-DD.'),
            places: z
              .array(z.object({ name: z.string().max(40), zone: z.string().describe('IANA time zone, like Asia/Jakarta.') }))
              .min(2)
              .max(6)
          })
        }
      )
    ]
  })
};
