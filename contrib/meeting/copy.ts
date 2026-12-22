import { DAY, minuteOf } from './shared';

const two = (value: number) => String(value).padStart(2, '0');
const clock = (time: number) => `${two(Math.floor(minuteOf(time) / 60))}:${two(minuteOf(time) % 60)}`;
const day = (time: number) => {
  if (time < 0) {
    return ' (day before)';
  }

  return time >= DAY ? ' (next day)' : '';
};

export const copy = {
  found: ['Compared time zones', 'Comparing time zones'],
  title: 'When everyone is at work',
  none: 'There is no hour when everyone is at work.',
  time: (time: number) => clock(time) + day(time),
  slot: (place: string, time: number) => `${place} ${clock(time)}${day(time)}`,
  copy: 'Copy time',
  copied: 'Copied'
} as const;
