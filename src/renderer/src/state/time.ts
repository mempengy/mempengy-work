import { copy } from '../../../themes/active';

export function ago(t: number) {
  const m = Math.floor((Date.now() - t) / 60000);
  if (m < 1) {
    return 'now';
  }

  if (m < 60) {
    return copy.common.time.shortMinutes(m);
  }

  const h = Math.floor(m / 60);

  return h < 24
    ? copy.common.time.shortHours(h)
    : h < 48
      ? copy.common.time.yesterday
      : new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}
