import { DAY, isWorking, type MeetingTimes } from '@mempengy/shared/features/meeting/shared';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/** Local time in `zone` at a moment, in minutes from midnight UTC on `date`'s calendar day. */
function localTime(at: number, zone: string, date: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: zone,
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    hourCycle: 'h23'
  }).formatToParts(at);
  const get = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((part) => part.type === type)?.value);

  return (Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute')) - Date.parse(`${date}T00:00:00Z`)) / MINUTE;
}

/** The moment `date` begins in `zone`. Searched for, because a zone's offset changes through the year. */
function startOfDay(zone: string, date: string): number {
  const utc = Date.parse(`${date}T00:00:00Z`);
  if (new Date(utc).toJSON()?.slice(0, 10) !== date) {
    throw new Error(`${date} is not a date.`);
  }

  for (let at = utc - 14 * HOUR; at <= utc + 14 * HOUR; at += 15 * MINUTE) {
    const time = localTime(at, zone, date);
    if (time >= 0 && time < DAY) {
      return at;
    }
  }

  throw new Error(`${date} does not exist in ${zone}.`);
}

export function meetingTimes(date: string, places: { name: string; zone: string }[]): MeetingTimes {
  const start = startOfDay(places[0].zone, date);
  const hours = Array.from({ length: 24 }, (_, hour) => hour);
  const rows = places.map(({ name, zone }) => ({ name, times: hours.map((hour) => localTime(start + hour * HOUR, zone, date)) }));

  return { date, places: rows, shared: hours.filter((hour) => rows.every((row) => isWorking(row.times[hour]))) };
}
