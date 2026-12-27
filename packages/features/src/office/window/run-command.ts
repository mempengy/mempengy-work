import { errorMessage } from '@mempengy/shared/feature-api/shared';
import { copy as officeCopy } from '@mempengy/shared/features/office/copy';
import { notice } from '@mempengy/feature-api/renderer';

/** What the Office editors answer: a command that could not be done is a result, not an error. */
type Outcome = { ok: boolean; failure?: { code: string; message: string } } | null | undefined | void;

/** Runs one editor command. When it fails the user is told why; one they stopped themselves (a closed file picker, say) needs no words. */
export async function runCommand(command: Promise<Outcome>): Promise<boolean> {
  try {
    const result = await command;
    if (!result || result.ok) {
      return true;
    }

    if (result.failure?.code !== 'aborted') {
      notice.value = officeCopy.editor.commandFailed(result.failure?.message ?? '');
    }
  } catch (e) {
    notice.value = officeCopy.editor.commandFailed(errorMessage(e));
  }

  return false;
}
