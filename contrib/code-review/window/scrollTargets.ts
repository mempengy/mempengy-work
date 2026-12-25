import type { PrivateNote } from '../common/types';
import { activeFilePath, requestFileReveal } from './state';

const RETRY_MS = 50;
const FLASH_CLASS = 'animate-[flash_1.4s_ease-out]';
const FLASH_MS = 1500;
const MAX_ATTEMPTS = 24;

/** Scrolls to the first of these elements that exists, trying again while a card that was asked to draw gets to it. */
function scrollToFirstPresent(ids: string[], block: ScrollLogicalPosition): void {
  let attempts = 0;
  const tryScroll = () => {
    const found = ids.map((id) => document.getElementById(id)).find((element) => element !== null);
    const isLastTry = attempts >= MAX_ATTEMPTS;
    // The first id is the one wanted; the rest are fallbacks, used only once it has had its time to appear.
    const target = document.getElementById(ids[0]) ?? (isLastTry ? found : null);
    if (target) {
      target.scrollIntoView({ behavior: 'auto', block });
      // A finding that was jumped to flashes, so the eye finds it among the code.
      if (target.id.startsWith('note-')) {
        target.classList.add(FLASH_CLASS);
        setTimeout(() => target.classList.remove(FLASH_CLASS), FLASH_MS);
      }

      // Cards that drew while we scrolled change the heights above, so the target may have moved: settle on it.
      setTimeout(() => document.getElementById(ids[0])?.scrollIntoView({ behavior: 'auto', block }), 250);

      return;
    }

    attempts += 1;
    if (!isLastTry) {
      setTimeout(tryScroll, RETRY_MS);
    }
  };

  tryScroll();
}

export function scrollToFile(filePath: string): void {
  activeFilePath.value = filePath;
  requestFileReveal(filePath);
  scrollToFirstPresent([`file-${filePath}`], 'start');
}

export function scrollToFinding(note: PrivateNote): void {
  activeFilePath.value = note.filePath;
  requestFileReveal(note.filePath);
  scrollToFirstPresent([`note-${note.id}`, `file-${note.filePath}`], 'center');
}
