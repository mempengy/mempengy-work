import { artifactMarker, findArtifactMarkers } from './inline-artifact-links';
import type { ArtifactKind } from './ipc';

/** The editor's inline link to an artifact. In Markdown it is the `[[kind:id|Title]]` marker. */
export const CHIP = 'artifactChip';

/** A piece of a block's inline content, as far as the chips care about it. */
export interface Inline {
  type: string;
  text?: string;
  styles?: Record<string, unknown>;
  props?: Record<string, unknown>;
  content?: unknown;
}

export const chip = (kind: ArtifactKind, id: number, title: string): Inline => ({ type: CHIP, props: { artifactId: String(id), kind, title } });

export const chipMarker = (item: Inline) => artifactMarker(item.props?.kind as ArtifactKind, Number(item.props?.artifactId), String(item.props?.title ?? ''));

/** Text that may hold a marker. A marker quoted as code is an example, not a link. */
const plain = (item: Inline) => item.type === 'text' && !item.styles?.code;

/**
 * Turn the markers in a run of text into chips. The run is read as one string, because a title with `*` or `_` in it
 * comes out of the Markdown parser in several styled pieces.
 */
function chipRun(run: Inline[]): Inline[] {
  const found = findArtifactMarkers(run.map((item) => item.text ?? '').join(''));
  if (!found.length) {
    return run;
  }

  const out: Inline[] = [];
  /** The text of the run between two positions, keeping each piece's styles. */
  const keep = (from: number, to: number) => {
    let at = 0;
    for (const piece of run) {
      const text = piece.text ?? '';
      const part = text.slice(Math.max(0, from - at), Math.max(0, to - at));
      if (part) {
        out.push({ ...piece, text: part });
      }

      at += text.length;
    }
  };

  let cursor = 0;
  for (const { index, end, marker } of found) {
    keep(cursor, index);
    out.push(chip(marker.kind, marker.id, marker.title));
    cursor = end;
  }

  keep(cursor, Infinity);

  return out;
}

export function markersToChips(content: Inline[]): Inline[] {
  const out: Inline[] = [];
  let run: Inline[] = [];
  const flush = () => {
    out.push(...chipRun(run));
    run = [];
  };

  for (const item of content) {
    if (plain(item)) {
      run.push(item);
    } else {
      flush();
      out.push(item);
    }
  }

  flush();

  return out;
}

export const chipsToMarkers = (content: Inline[]): Inline[] =>
  content.map((item) => (item.type === CHIP ? { type: 'text', text: chipMarker(item), styles: {} } : item));

type Cell = Inline[] | { content: Inline[] };

/** Apply `change` to a block's inline content, or to every cell of a table. Other content is returned as it is. */
export function mapContent(content: unknown, change: (items: Inline[]) => Inline[]): unknown {
  if (Array.isArray(content)) {
    return change(content as Inline[]);
  }

  const table = content as { type?: string; rows?: { cells: Cell[] }[] } | undefined;
  if (table?.type !== 'tableContent' || !table.rows) {
    return content;
  }

  const cell = (entry: Cell) => (Array.isArray(entry) ? change(entry) : { ...entry, content: change(entry.content) });

  return { ...table, rows: table.rows.map((row) => ({ ...row, cells: row.cells.map(cell) })) };
}
