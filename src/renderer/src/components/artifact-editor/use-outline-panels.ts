import { useEffect } from 'preact/hooks';
import { useDismiss } from '../ui/use-dismiss';
import type { DocLayout } from './use-doc-layout';
import { usePaneView } from '@/components/pane-view';

/** Tells the pane's header about the list of headings, and closes what was open over one document. Returns whether the rail shows. */
export function useOutlinePanels(layout: DocLayout, has: boolean, id: string | null, docId: number) {
  const { historyOpen, outlineHidden, outlineListed, outlineOpen, outlineRail } = usePaneView();
  const { headings, rail, picked } = layout.outline;
  const listed = has && headings.length > 1;

  useEffect(() => {
    outlineListed.value = listed;
    outlineRail.value = rail;
    if (!listed || rail) {
      outlineOpen.value = false;
    }

    return () => void (outlineListed.value = false);
  }, [listed, rail, outlineListed, outlineRail, outlineOpen]);

  // What was open over one document does not follow to the next.
  useEffect(() => {
    picked.current = false;
    outlineOpen.value = false;
    historyOpen.value = false;
    // oxlint-disable-next-line react/exhaustive-deps -- only for another document; the ref is stable
  }, [id, docId, outlineOpen, historyOpen]);

  useDismiss(outlineOpen.value, 'outline', () => (outlineOpen.value = false));
  useDismiss(historyOpen.value, 'history', () => (historyOpen.value = false));

  return listed && rail && !outlineHidden.value;
}
