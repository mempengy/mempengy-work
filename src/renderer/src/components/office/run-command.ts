import { errorMessage } from '../../../../shared/errors';
import { notice } from '@/state/notice';
import { copy } from '../../../../themes/active';

/** What the Office editors answer: a command that could not be done is a result, not an error. */
type Outcome = { ok: boolean; failure?: { code: string; message: string } } | null | undefined | void;

/** Runs one editor command. When it fails the user is told why; one they stopped themselves (a closed file picker, say) needs no words. */
export async function runCommand(command: Promise<Outcome>): Promise<boolean> {
  try {
    const r = await command;
    if (!r || r.ok) {
      return true;
    }

    if (r.failure?.code !== 'aborted') {
      notice.value = copy.editor.office.commandFailed(r.failure?.message ?? '');
    }
  } catch (e) {
    notice.value = copy.editor.office.commandFailed(errorMessage(e));
  }

  return false;
}
