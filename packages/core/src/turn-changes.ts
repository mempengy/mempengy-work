import type { ChangedFile } from '@mempengy/shared/events';

/**
 * Whether a folder's changes are worth a "Changed files" card. Code chats always show them. In a work chat the
 * agent's own scratch outputs are not news (the Files tab lists them), so a card appears only when the agent altered
 * or removed a file that was already there, or changed a folder the user linked.
 */
export function worthShowing(mode: string | undefined, linked: boolean, files: Pick<ChangedFile, 'status'>[]): boolean {
  if (!files.length) {
    return false;
  }

  if (mode !== 'work') {
    return true;
  }

  return linked || files.some((file) => file.status !== 'A');
}
