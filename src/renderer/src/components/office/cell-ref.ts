/**
 * Comments on a spreadsheet are anchored the way document comments are, by a quote: here the cell or range as the user would type it,
 * `Sheet1!B2` or `'Q3 Sales'!A1:C4`. The agent reads the same text, so it knows which cells a thread is about.
 */
export const cellQuote = (sheet: string, ref: string): string => `${/^[\w.]+$/.test(sheet) ? sheet : `'${sheet.replace(/'/g, "''")}'`}!${ref}`;

const TABS = "[role='tablist'][aria-label='Sheets']";
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The sheet and cell the user has selected, read back from the editor's own tab strip and name box. */
export function currentCell(): { sheet: string; ref: string } | null {
  const sheet = document.querySelector(`${TABS} [role='tab'][aria-selected='true']`)?.textContent;
  const ref = document.querySelector<HTMLInputElement>("[data-testid='xlsx-name-box']")?.value.trim();

  return sheet && ref ? { sheet, ref } : null;
}

/** Selects the cells a quote names: switches to its sheet, then types the reference into the name box, as a user would. */
export async function goToCell(quote: string): Promise<void> {
  const m = /^(?:'((?:[^']|'')+)'|([^!]+))!(.+)$/.exec(quote.trim());
  if (!m) {
    return;
  }

  const sheet = (m[1] ?? m[2]!).replace(/''/g, "'");
  const tab = [...document.querySelectorAll<HTMLElement>(`${TABS} [role='tab']`)].find((t) => t.textContent === sheet);
  if (tab && tab.getAttribute('aria-selected') !== 'true') {
    tab.click();
    await wait(80);
  }

  const box = document.querySelector<HTMLInputElement>("[data-testid='xlsx-name-box']");
  if (!box) {
    return;
  }

  box.focus();
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(box, m[3]);
  box.dispatchEvent(new Event('input', { bubbles: true }));
  box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
}
