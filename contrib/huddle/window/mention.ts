import { setFocus } from './state';
import { notice } from '../../../src/renderer/src/state';
import { ipcErrorMessage } from '@/lib/errors';
import { huddleClient } from './client';

/** Forgets who the user is talking to: the next message goes to the facilitator again. */
export function clearFocus(threadId: string) {
  setFocus(threadId, null);
  huddleClient.clearFocus(threadId).catch((e) => (notice.value = ipcErrorMessage(e)));
}
