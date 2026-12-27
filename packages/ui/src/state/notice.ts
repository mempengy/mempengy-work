/** The message shown when something the user asked for fails. */
import { signal } from '@preact/signals';
import { ipcErrorMessage } from '@/lib/errors';

export const notice = signal<string | null>(null);

export async function guarded<Value>(pending: Promise<Value>): Promise<Value | undefined> {
  try {
    return await pending;
  } catch (e) {
    notice.value = ipcErrorMessage(e);

    return undefined;
  }
}
