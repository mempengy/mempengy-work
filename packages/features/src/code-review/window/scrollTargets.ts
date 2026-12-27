import type { CommentThread, PrivateNote } from '@mempengy/shared/features/code-review/common/types';
import { activeFilePath, requestFileReveal } from './state';

const RETRY_MS = 50;
const FLASH_CLASS = 'cr-flash';
const FLASH_MS = 950;
const MAX_ATTEMPTS = 24;

function flashElement(target: HTMLElement): void {
  const card = target.querySelector<HTMLElement>('[data-cr-card]') ?? target;
  card.classList.remove(FLASH_CLASS);
  // Restart the ring animation cleanly if jumped to twice in a row.
  void card.offsetWidth;
  card.classList.add(FLASH_CLASS);
  setTimeout(() => card.classList.remove(FLASH_CLASS), FLASH_MS);
}

/** Scrolls to the first of these elements that exists, trying again while a card that was asked to draw gets to it. */
function scrollToFirstPresent(ids: string[], block: ScrollLogicalPosition, shouldFlash: boolean): void {
  let attempts = 0;
  const tryScroll = () => {
    const found = ids.map((id) => document.getElementById(id)).find((element) => element !== null);
    const isLastTry = attempts >= MAX_ATTEMPTS;
    // The first id is the one wanted; the rest are fallbacks, used only once it has had its time to appear.
    const target = document.getElementById(ids[0]) ?? (isLastTry ? found : null);
    if (target) {
      const behavior: ScrollBehavior = attempts === 0 ? 'smooth' : 'auto';
      target.scrollIntoView({ behavior, block });
      if (shouldFlash) {
        flashElement(target);
      }

      if (attempts > 0) {
        // Cards that drew while we waited may shift heights slightly; settle once.
        setTimeout(() => document.getElementById(ids[0])?.scrollIntoView({ behavior: 'auto', block }), 220);
      }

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
  scrollToFirstPresent([`file-${filePath}`], 'start', false);
}

export function scrollToFinding(note: PrivateNote): void {
  activeFilePath.value = note.filePath;
  requestFileReveal(note.filePath);
  scrollToFirstPresent([`note-${note.id}`, `file-${note.filePath}`], 'center', true);
}

export function scrollToThread(thread: CommentThread): void {
  activeFilePath.value = thread.filePath;
  requestFileReveal(thread.filePath);
  scrollToFirstPresent([`thread-${thread.id}`, `file-${thread.filePath}`], 'center', true);
}
