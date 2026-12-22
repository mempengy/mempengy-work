/** The message shown when something the user asked for fails. */
import { signal } from '@preact/signals';
import { ipcErrorMessage } from '@/lib/errors';

export const notice = signal<string | null>(null);

export async function guarded<T>(p: Promise<T>): Promise<T | undefined> {
  try {
    return await p;
  } catch (e) {
    notice.value = ipcErrorMessage(e);

    return undefined;
  }
}
