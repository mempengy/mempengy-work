/** The message shown when something the user asked for fails. */
import { signal } from '@preact/signals-react';
import { ipcErrorMessage } from '@/lib/errors';

/** A plain sentence, or a short heading with a line that says what to do about it. */
export type Notice = string | { title: string; body: string };

export const notice = signal<Notice | null>(null);

/** The whole notice as one line of text, for places that have room for no more. */
export function noticeText(value: Notice | null): string | null {
  if (value === null || typeof value === 'string') {
    return value;
  }

  return `${value.title} ${value.body}`;
}

export async function guarded<Value>(pending: Promise<Value>): Promise<Value | undefined> {
  try {
    return await pending;
  } catch (e) {
    notice.value = ipcErrorMessage(e);

    return undefined;
  }
}
