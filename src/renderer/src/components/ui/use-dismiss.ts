import { useEffect } from 'preact/hooks';

/**
 * Closes a popover on Escape or on a press outside it. Mark the popover and the button that opens it with
 * `data-popover="<name>"`, so pressing the button toggles instead of closing and opening again.
 */
export function useDismiss(open: boolean, name: string, close: () => void) {
  useEffect(() => {
    if (!open) {
      return;
    }

    const press = (e: Event) => {
      if (!(e.target as Element).closest?.(`[data-popover="${name}"]`)) {
        close();
      }
    };

    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') {
        return;
      }

      e.stopPropagation();
      close();
    };

    // On the window and capturing, so the innermost thing open takes Escape before anything behind it.
    window.addEventListener('pointerdown', press, true);
    window.addEventListener('keydown', key, true);

    return () => {
      window.removeEventListener('pointerdown', press, true);
      window.removeEventListener('keydown', key, true);
    };
    // oxlint-disable-next-line react/exhaustive-deps -- `close` is a new function every render; listeners are tied to `open` and `name`
  }, [open, name]);
}
