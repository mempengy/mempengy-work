import type { RefObject } from 'preact';
import { useEffect } from 'preact/hooks';
import type { DiffFile } from '@mempengy/shared/features/code-review/common/types';
import { activeFilePath } from './state';

const HEADER_SLACK = 48;

/** Keeps the active file in step with the file under the top edge of the diff. One read per frame, on the cards found once. */
export function useScrollSpy(areaRef: RefObject<HTMLElement | null>, files: readonly DiffFile[]): void {
  useEffect(() => {
    const area = areaRef.current;
    if (!area) {
      return;
    }

    // A review just opened, or its files changed: the reader is at the first one.
    activeFilePath.value = files[0]?.path ?? null;
    const cards = files.map((file) => ({ path: file.path, element: document.getElementById(`file-${file.path}`) }));
    let frame = 0;
    const onScroll = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const top = area.getBoundingClientRect().top + HEADER_SLACK;
        const current = cards.find((card) => card.element !== null && card.element.getBoundingClientRect().bottom > top);
        if (current) {
          activeFilePath.value = current.path;
        }
      });
    };

    area.addEventListener('scroll', onScroll, { passive: true });

    return () => {
      cancelAnimationFrame(frame);
      area.removeEventListener('scroll', onScroll);
    };
  }, [areaRef, files]);
}
