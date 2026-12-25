import { useEffect, useRef, useState } from 'preact/hooks';
import { countMenuOverBrowser } from '@/layout';
import { browserApi } from '@/browser-api';
import { clearBrowserPreview, showBrowserPreview } from '@/browser';

const afterPaint = () => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
const nextFrame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

/** Puts a still picture of the page where the native browser view is (when one can be captured), and hides the view. */
async function freezeBrowser(tabId: string) {
  try {
    const image = await browserApi.screenshot(tabId);
    if (image) {
      const preview = new Image();
      preview.src = `data:image/png;base64,${image}`;
      await preview.decode();
      showBrowserPreview(tabId, image);
      await nextFrame();
    }
  } catch {
    // No website open or capture unavailable: still hide the native view so the menu can open.
  }

  await browserApi.bounds(tabId, null).catch(() => {});
}

/** Opening the menu over the browser first swaps the native view for a picture of it. */
export function useMenuOverBrowser(browserTabId: string | undefined) {
  const [open, setOpen] = useState(false);
  const pending = useRef(false);
  // Set while the native browser view is hidden for this menu, which lasts until the menu has animated out.
  const held = useRef<{ tabId?: string } | null>(null);
  const clearTimer = useRef<number | undefined>(undefined);
  const release = () => {
    if (!held.current) {
      return;
    }

    const { tabId } = held.current;
    held.current = null;
    // Keep the picture until the native view is back over it, so the slot never flashes empty.
    if (tabId) {
      countMenuOverBrowser(tabId, -1);
      clearTimer.current = window.setTimeout(() => clearBrowserPreview(tabId), 100);
    }
  };

  useEffect(() => release, []);
  const onOpenChange = (next: boolean) => {
    // Reopened while still animating out: the view is already hidden.
    if (!next || held.current) {
      setOpen(next);

      return;
    }

    if (pending.current) {
      return;
    }

    pending.current = true;
    window.clearTimeout(clearTimer.current);
    const tabId = window.pengy ? browserTabId : undefined;
    void (async () => {
      if (tabId) {
        await freezeBrowser(tabId);
      }

      held.current = { tabId };
      // Hide this pane's native browser view before the HTML menu is rendered. A pane with no page open hides nothing.
      if (tabId) {
        countMenuOverBrowser(tabId, 1);
        await afterPaint();
      }

      pending.current = false;
      setOpen(true);
    })().catch(() => {
      pending.current = false;
      if (tabId) {
        clearBrowserPreview(tabId);
      }
    });
  };

  return { open, onOpenChange, release };
}
