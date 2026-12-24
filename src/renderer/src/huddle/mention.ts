import { api } from '../api';
import { setFocus } from './state';
import { notice } from '../state';
import { ipcErrorMessage } from '@/lib/errors';

/** Forgets who the user is talking to: the next message goes to the facilitator again. */
export function clearFocus(threadId: string) {
  setFocus(threadId, null);
  api.huddle.clearFocus(threadId).catch((e) => (notice.value = ipcErrorMessage(e)));
}
