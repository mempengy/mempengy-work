import { useEffect, useState } from 'preact/hooks';
import { usePaneDom } from '../../../src/renderer/src/components/pane-view';

export const TABS = "[role='tablist'][aria-label='Sheets']";

export type Sheet = { index: number; name: string; active: boolean };

/** The editor draws its own sheet tabs and offers no list of them, so read them back from there. */
export function useSheets(): Sheet[] {
  const paneDom = usePaneDom();
  const [sheets, set] = useState<Sheet[]>([]);
  useEffect(() => {
    let raf = 0;
    let last = '';
    const read = () => {
      raf = 0;
      const next = [...paneDom().querySelectorAll<HTMLElement>(`${TABS} [role='tab']`)].map((tab, i) => ({
        index: Number(tab.dataset['sheetIndex'] ?? i),
        name: tab.textContent ?? '',
        active: tab.getAttribute('aria-selected') === 'true'
      }));
      const key = JSON.stringify(next);
      if (key !== last) {
        last = key;
        set(next);
      }
    };

    read();
    // The editor swaps its whole tab list when the workbook changes, so watch the page, not one list.
    const mo = new MutationObserver(() => {
      if (!raf) {
        raf = requestAnimationFrame(read);
      }
    });
    mo.observe(paneDom(), { childList: true, subtree: true, attributes: true, attributeFilter: ['aria-selected'], characterData: true });

    return () => {
      mo.disconnect();
      if (raf) {
        cancelAnimationFrame(raf);
      }
    };
  }, [paneDom]);

  return sheets;
}

export const goToSheet = (root: ParentNode, index: number) => root.querySelector<HTMLElement>(`${TABS} [data-sheet-index='${index}']`)?.click();
