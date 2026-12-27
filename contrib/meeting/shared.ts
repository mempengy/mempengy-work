/** Compares working hours across time zones, and draws the result in the chat: the example of a tool view. */
import type { FeatureManifest } from '../../src/feature-api/contract';

export const meeting: FeatureManifest = {
  id: 'meeting',
  tools: {
    meeting_times: { effect: 'internal', view: true, limits: { repeat: 'guard', rereadable: true } }
  },
  toolGroups: {
    meeting: { summary: 'find a meeting time across time zones', tools: ['meeting_times'] }
  }
};

export interface Place {
  name: string;
  /**
   * The local time at each hour of the first place's day, in minutes from midnight on `date`. Below 0 is the day before,
   * and 1440 or more the day after.
   */
  times: number[];
}

export interface MeetingTimes {
  /** The day in the first place, as YYYY-MM-DD. */
  date: string;
  places: Place[];
  /** Positions in `times` where an hour's meeting fits the working day everywhere. */
  shared: number[];
}

export const DAY = 1440;
/** The time of day, whichever day it is on. */
export const minuteOf = (time: number) => ((time % DAY) + DAY) % DAY;

const [OPENS, CLOSES] = [9 * 60, 18 * 60];

/** Whether an hour that starts then is inside the working day. */
export const isWorking = (time: number) => minuteOf(time) >= OPENS && minuteOf(time) + 60 <= CLOSES;
