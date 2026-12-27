/** Why a save was refused for size. The window shows the message as it is and may offer what to do from the code. */
export type StorageLimitCode = 'upload_too_large' | 'quota_exceeded';

/** What a user has stored, and what the server lets them store. A limit left out is none. */
export interface StorageUsage {
  usedBytes: number;
  quotaBytes?: number;
  maxUploadBytes?: number;
}

const UNITS = ['B', 'KB', 'MB', 'GB', 'TB'] as const;

/** `1536` as `1.5 KB`, for a message or a readout. */
export function formatBytes(bytes: number): string {
  let value = Math.max(0, bytes);
  let unit = 0;
  while (value >= 1024 && unit < UNITS.length - 1) {
    value /= 1024;
    unit += 1;
  }

  const shown = unit === 0 || value >= 10 ? Math.round(value) : Math.round(value * 10) / 10;

  return `${shown} ${UNITS[unit]}`;
}
