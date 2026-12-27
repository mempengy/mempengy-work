import { copy } from '@mempengy/themes/active';

export function ago(timestamp: number) {
  const minutes = Math.floor((Date.now() - timestamp) / 60000);
  if (minutes < 1) {
    return 'now';
  }

  if (minutes < 60) {
    return copy.common.time.shortMinutes(minutes);
  }

  const hours = Math.floor(minutes / 60);

  if (hours < 24) {
    return copy.common.time.shortHours(hours);
  }

  return hours < 48 ? copy.common.time.yesterday : new Date(timestamp).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}
