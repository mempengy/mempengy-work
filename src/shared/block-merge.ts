// A document is edited by the user in the editor and by the agent in the store, possibly at once. Saving merges the two block by
// block instead of letting one overwrite the other. Three texts take part: `base` (what the editor last had in step with the store),
// `mine` (what the editor has now) and `theirs` (what the store has now). The editor writes Markdown its own way, so `theirs` is
// compared with `base` loosely, and a block the user did not touch keeps the store's text.

/** A run of one list replaced by another: `a[from, to)` becomes `insert`. */
export interface Hunk<Item> {
  from: number;
  to: number;
  insert: Item[];
}

/** The changes that turn `a` into `b`, in order, from their longest common subsequence. */
export function diffBlocks<Item>(left: Item[], right: Item[], same: (first: Item, second: Item) => boolean): Hunk<Item>[] {
  const len = Array.from({ length: left.length + 1 }, () => new Array<number>(right.length + 1).fill(0));
  for (let i = left.length - 1; i >= 0; i--) {
    for (let j = right.length - 1; j >= 0; j--) {
      len[i][j] = same(left[i], right[j]) ? len[i + 1][j + 1] + 1 : Math.max(len[i + 1][j], len[i][j + 1]);
    }
  }

  const out: Hunk<Item>[] = [];
  let open: Hunk<Item> | null = null;
  for (let i = 0, j = 0; i < left.length || j < right.length;) {
    if (i < left.length && j < right.length && same(left[i], right[j])) {
      open = null;
      i++;
      j++;
      continue;
    }

    if (!open) {
      out.push((open = { from: i, to: i, insert: [] }));
    }

    if (j >= right.length || (i < left.length && len[i + 1][j] >= len[i][j + 1])) {
      open.to = ++i;
    } else {
      open.insert.push(right[j++]);
    }
  }

  return out;
}

export interface Block {
  text: string;
  /** The next block followed with no blank line between. */
  tight: boolean;
}

const ITEM = /^(?:[*+-]|\d+[.)])(?:\s|$)/;
const RULE = /^([-*_])(?:\s*\1){2,}\s*$/;
const HEADING = /^#{1,6}(?:\s|$)/;
const FENCE = /^\s*(```|~~~)/;

/** Whether a line starts a block of its own when it is not indented. */
const startsBlock = (line: string): boolean => ITEM.test(line) || RULE.test(line) || HEADING.test(line) || FENCE.test(line);

/** Rules and headings are one line long. */
const isSingleLine = (line: string): boolean => RULE.test(line) || HEADING.test(line);

/** Top-level blocks: paragraphs, headings, tables, code fences and each top-level list item with what is nested under it. */
export function splitBlocks(md: string): Block[] {
  const out: Block[] = [];
  let lines: string[] = [];
  let fence = '';
  let blank = false;
  const end = (tight: boolean) => {
    if (lines.length) {
      out.push({ text: lines.join('\n'), tight });
    }

    lines = [];
  };

  const endAtBlankLine = () => {
    if (lines.length) {
      end(false);
    } else if (out.length) {
      out[out.length - 1].tight = false;
    }

    blank = true;
  };

  const addLine = (line: string) => {
    const indented = /^\s/.test(line);
    // Indented text after a blank line still belongs to the list item above it.
    if (blank && indented && !lines.length && out.length && ITEM.test(out[out.length - 1].text)) {
      lines = [...out.pop()!.text.split('\n'), ''];
    }

    blank = false;
    if (!indented && startsBlock(line)) {
      end(true);
    }

    const open = FENCE.exec(line);
    if (open) {
      fence = open[1];
    }

    lines.push(line);
    if (!indented && isSingleLine(line)) {
      end(true);
    }
  };

  for (const line of md.replace(/\r\n/g, '\n').split('\n')) {
    if (fence) {
      lines.push(line);
      if (line.trim().startsWith(fence)) {
        fence = '';
      }
    } else if (!line.trim()) {
      endAtBlankLine();
    } else {
      addLine(line);
    }
  }

  end(false);

  return out;
}

/** A block with the differences between Markdown writers taken out: list markers, escapes, emphasis marks and spacing. */
export function loose(text: string): string {
  if (RULE.test(text)) {
    return '---';
  }

  return text
    .replace(/^(\s*)[*+-](?=\s)/gm, '$1-')
    .replace(/^(\s*)\d+[.)](?=\s)/gm, '$11.')
    .replace(/\\/g, '')
    .replace(/_/g, '*')
    .replace(/-{3,}/g, '---')
    .replace(/\s+/g, '');
}

export function joinBlocks(blocks: Block[]): string {
  return blocks
    .map((block, i) =>
      i === blocks.length - 1 ? block.text : block.text + (block.tight && ITEM.test(block.text) && ITEM.test(blocks[i + 1].text) ? '\n' : '\n\n')
    )
    .join('');
}
