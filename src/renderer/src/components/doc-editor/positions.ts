/** Where things are in the rendered document. Read only: ProseMirror owns this DOM. */
import { PENDING } from '../../../../shared/outline';
import { copy } from '../../../../themes/active';
import type { Heading } from '../DocOutline';

export interface Mark {
  top: number;
  left: number;
  width: number;
  height: number;
  intent: string;
}

/** Where a block the agent changed is, and whether it starts a run of them (which carries the name). */
export interface Spot {
  id: string;
  top: number;
  left: number;
  width: number;
  height: number;
  first: boolean;
}

export function findSpots(root: HTMLElement | null, ids: Iterable<string>): Spot[] {
  if (!root) {
    return [];
  }

  const base = root.getBoundingClientRect();
  const out: Spot[] = [];
  for (const id of ids) {
    const el = root.querySelector<HTMLElement>(`[data-id="${id}"]`);
    if (!el) {
      continue;
    }

    const rect = el.getBoundingClientRect();
    out.push({
      id,
      top: Math.round(rect.top - base.top),
      left: Math.round(rect.left - base.left),
      width: Math.round(rect.width),
      height: Math.round(rect.height),
      first: true
    });
  }

  out.sort((first, second) => first.top - second.top);

  return out.map((spot, i) => ({ ...spot, first: i === 0 || spot.top - (out[i - 1].top + out[i - 1].height) > 8 }));
}

/**
 * Where the pending-section markers are on screen. Read only: the editor's own DOM is never touched, because
 * ProseMirror rebuilds nodes whose attributes it did not set, which would loop with anything that writes there.
 */
export function findMarks(root: HTMLElement | null): Mark[] {
  if (!root) {
    return [];
  }

  const only = new RegExp(`^${PENDING.source}$`);
  const base = root.getBoundingClientRect();
  const out: Mark[] = [];
  for (const el of root.querySelectorAll<HTMLElement>('.bn-inline-content')) {
    const match = (el.textContent ?? '').trim().match(only);
    if (!match) {
      continue;
    }

    const rect = el.getBoundingClientRect();
    out.push({
      top: Math.round(rect.top - base.top),
      left: Math.round(rect.left - base.left),
      width: Math.round(el.closest('.bn-block-content')?.getBoundingClientRect().width ?? rect.width),
      height: Math.max(28, Math.round(rect.height)),
      intent: match[1] || copy.editor.doc.toBeWritten
    });
  }

  return out;
}

/** The headings on screen, without the document's title. */
export function findHeadings(root: HTMLElement | null): Heading[] {
  const all = [...(root?.querySelectorAll<HTMLElement>(".bn-block-content[data-content-type='heading']") ?? [])];

  return all.flatMap((el) => {
    const level = Number(el.dataset.level ?? 1);
    const id = el.closest<HTMLElement>('[data-id]')?.dataset.id;
    const text = el.textContent?.trim();

    return id && text ? [{ id, level, text }] : [];
  });
}
