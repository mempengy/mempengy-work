import { useEffect, useRef, useState } from 'preact/hooks';
import { countMenuOverNativeView } from '@/layout';
import { featureTab } from '@/contrib-host/registry';
import { renderSurface } from '@/surface';
import { isContribTab, type Tab } from '@/tabs';

const afterPaint = () => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));

/** The tab's native view, when it has one: what a menu opening over it has to hide. */
function nativeViewOf(tab: Tab | undefined) {
  const view = tab && isContribTab(tab) ? featureTab(tab.kind)?.nativeView : undefined;

  return tab && isContribTab(tab) && tab.id !== undefined && view
    ? { id: tab.id, freeze: () => view.freeze(tab as never), thaw: () => view.thaw(tab as never) }
    : undefined;
}

/** Opening a menu over a tab with a native view first swaps the view for a picture of it. */
export function useMenuOverNativeView(activeTab: Tab | undefined) {
  const [open, setOpen] = useState(false);
  const pending = useRef(false);
  // Set while the native view is hidden for this menu, which lasts until the menu has animated out.
  const held = useRef<{ view?: ReturnType<typeof nativeViewOf> } | null>(null);
  const clearTimer = useRef<number | undefined>(undefined);
  const release = () => {
    if (!held.current) {
      return;
    }

    const { view } = held.current;
    held.current = null;
    // Keep the picture until the native view is back over it, so the slot never flashes empty.
    if (view) {
      countMenuOverNativeView(view.id, -1);
      clearTimer.current = window.setTimeout(view.thaw, 100);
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
    const view = renderSurface() === 'electron' ? nativeViewOf(activeTab) : undefined;
    void (async () => {
      if (view) {
        await view.freeze();
      }

      held.current = { view };
      // Hide this pane's native view before the HTML menu is rendered. A pane with no page open hides nothing.
      if (view) {
        countMenuOverNativeView(view.id, 1);
        await afterPaint();
      }

      pending.current = false;
      setOpen(true);
    })().catch(() => {
      pending.current = false;
      view?.thaw();
    });
  };

  return { open, onOpenChange, release };
}
