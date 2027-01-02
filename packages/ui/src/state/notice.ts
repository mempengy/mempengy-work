/** The message shown when something the user asked for fails. */
import { signal } from '@preact/signals-react';
import { copy } from '@mempengy/themes/active';
import { ipcErrorMessage, isTransientCloudError } from '@/lib/errors';

export interface NoticeAction {
  label: string;
  onClick: () => void;
}

/** A plain sentence, or a short heading with an optional detail line and recovery action. */
export type Notice = string | { title: string; body?: string; action?: NoticeAction };

export const notice = signal<Notice | null>(null);

const DEDUPE_WINDOW_MS = 4000;
let lastText: string | null = null;
let lastAt = 0;

/** The whole notice as one line of text, for places that have room for no more. */
export function noticeText(value: Notice | null): string | null {
  if (value === null || typeof value === 'string') {
    return value;
  }

  return value.body ? `${value.title} ${value.body}` : value.title;
}

/** Shows a notice, skipping duplicate identical messages fired within a short burst window. */
export function pushNotice(next: Notice): void {
  const text = noticeText(next);
  const now = Date.now();
  if (text && text === lastText && notice.peek() !== null && now - lastAt < DEDUPE_WINDOW_MS) {
    return;
  }

  lastText = text;
  lastAt = now;
  notice.value = next;
}

export interface NotifyErrorOptions {
  /** Background/passive fetches stay quiet when the cloud is already known to be offline. */
  isPassive?: boolean;
  isCloudOffline?: boolean;
  cloudName?: string;
  retry?: () => void;
}

/** Formats an error into a calm, deduplicated notice, optionally with a one-click retry action. */
export function notifyError(error: unknown, options?: NotifyErrorOptions): void {
  if (options?.isPassive && options.isCloudOffline && isTransientCloudError(error)) {
    return;
  }

  const message = ipcErrorMessage(error, options?.cloudName);
  if (options?.retry) {
    const retry = options.retry;
    pushNotice({
      title: message,
      action: {
        label: copy.common.tryAgain,
        onClick: () => {
          notice.value = null;
          retry();
        }
      }
    });

    return;
  }

  pushNotice(message);
}

/** Resets deduplication state (intended for tests). */
export function resetNoticeDedupe(): void {
  lastText = null;
  lastAt = 0;
}

export async function guarded<Value>(pending: Promise<Value>): Promise<Value | undefined> {
  try {
    return await pending;
  } catch (e) {
    notifyError(e);

    return undefined;
  }
}
