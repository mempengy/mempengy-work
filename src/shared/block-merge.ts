// A document is edited by the user in the editor and by the agent in the store, possibly at once. Saving merges the two block by
// block instead of letting one overwrite the other. Three texts take part: `base` (what the editor last had in step with the store),
// `mine` (what the editor has now) and `theirs` (what the store has now). The editor writes Markdown its own way, so `theirs` is
// compared with `base` loosely, and a block the user did not touch keeps the store's text.

/** A run of one list replaced by another: `a[from, to)` becomes `insert`. */
export interface Hunk<T> {
  from: number;
  to: number;
  insert: T[];
}

/** The changes that turn `a` into `b`, in order, from their longest common subsequence. */
export function diffBlocks<T>(a: T[], b: T[], same: (x: T, y: T) => boolean): Hunk<T>[] {
  const len = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      len[i][j] = same(a[i], b[j]) ? len[i + 1][j + 1] + 1 : Math.max(len[i + 1][j], len[i][j + 1]);
    }
  }

  const out: Hunk<T>[] = [];
  let open: Hunk<T> | null = null;
  for (let i = 0, j = 0; i < a.length || j < b.length;) {
    if (i < a.length && j < b.length && same(a[i], b[j])) {
      open = null;
      i++;
      j++;
      continue;
    }

    if (!open) {
      out.push((open = { from: i, to: i, insert: [] }));
    }

    if (j >= b.length || (i < a.length && len[i + 1][j] >= len[i][j + 1])) {
      open.to = ++i;
    } else {
      open.insert.push(b[j++]);
    }
  }

  return out;
}

interface Block {
  text: string;
  /** The next block followed with no blank line between. */
  tight: boolean;
}

const ITEM = /^(?:[*+-]|\d+[.)])(?:\s|$)/;
const BULLET = /^([*+-])\s+/;
const RULE = /^([-*_])(?:\s*\1){2,}\s*$/;
const HEADING = /^#{1,6}(?:\s|$)/;
const FENCE = /^\s*(```|~~~)/;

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

  for (const line of md.replace(/\r\n/g, '\n').split('\n')) {
    if (fence) {
      lines.push(line);
      if (line.trim().startsWith(fence)) {
        fence = '';
      }

      continue;
    }

    if (!line.trim()) {
      if (lines.length) {
        end(false);
      } else if (out.length) {
        out[out.length - 1].tight = false;
      }

      blank = true;
      continue;
    }

    const indented = /^\s/.test(line);
    // Indented text after a blank line still belongs to the list item above it.
    if (blank && indented && !lines.length && out.length && ITEM.test(out[out.length - 1].text)) {
      lines = [...out.pop()!.text.split('\n'), ''];
    }

    blank = false;
    if (!indented && (ITEM.test(line) || RULE.test(line) || HEADING.test(line) || FENCE.test(line))) {
      end(true);
    }

    const open = FENCE.exec(line);
    if (open) {
      fence = open[1];
    }

    lines.push(line);
    if (!indented && (RULE.test(line) || HEADING.test(line))) {
      end(true);
    }
  }

  end(false);

  return out;
}

/** A block with the differences between Markdown writers taken out: list markers, escapes, emphasis marks and spacing. */
function loose(text: string): string {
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

/** Equal-sized replacements are taken block by block, so a clash on one block does not take its neighbours with it. */
const perBlock = (hunks: Hunk<Block>[]): Hunk<Block>[] =>
  hunks.flatMap((h) => (h.to - h.from === h.insert.length ? h.insert.map((b, i) => ({ from: h.from + i, to: h.from + i + 1, insert: [b] })) : [h]));

const clash = (a: Hunk<Block>, b: Hunk<Block>) => {
  if (a.from === a.to) {
    return b.from < a.from && a.from < b.to;
  }

  if (b.from === b.to) {
    return a.from < b.from && b.from < a.to;
  }

  return a.from < b.to && b.from < a.to;
};

function join(blocks: Block[]): string {
  return blocks
    .map((b, i) => (i === blocks.length - 1 ? b.text : b.text + (b.tight && ITEM.test(b.text) && ITEM.test(blocks[i + 1].text) ? '\n' : '\n\n')))
    .join('');
}

/**
 * Puts the user's changes (`base` → `mine`) and the other side's (`base` → `theirs`) together. Where both changed the same block,
 * the user's text stays. New blocks added by both at one place are both kept.
 */
export function mergeMarkdown(base: string, mine: string, theirs: string): string {
  if (mine === base) {
    return theirs;
  }

  if (theirs === base) {
    return mine;
  }

  const B = splitBlocks(base);
  const M = splitBlocks(mine);
  const T = splitBlocks(theirs);
  const byUser = perBlock(diffBlocks(B, M, (x, y) => x.text === y.text));
  const changes = diffBlocks(B, T, (x, y) => loose(x.text) === loose(y.text));
  // Which block of `theirs` stands for each block of `base` it left alone, to keep the store's own spelling of it.
  const stored = new Map<number, Block>();
  let i = 0;
  let j = 0;
  for (const h of [...changes, { from: B.length, to: B.length, insert: [] }]) {
    while (i < h.from) {
      stored.set(i++, T[j++]);
    }

    i = h.to;
    j += h.insert.length;
  }

  const same = (a: Hunk<Block>, b: Hunk<Block>) =>
    a.from === b.from && a.to === b.to && a.insert.map((x) => loose(x.text)).join('\n') === b.insert.map((x) => loose(x.text)).join('\n');
  const byOther = perBlock(changes).filter((t) => !byUser.some((u) => clash(t, u) || same(t, u)));
  // At one position: what was added comes before what replaces the block there, the store's additions before the user's.
  const hunks = [...byOther, ...byUser].sort((a, b) => a.from - b.from || Number(a.to > a.from) - Number(b.to > b.from));
  const out: Block[] = [];
  let next = 0;
  for (let at = 0; at <= B.length;) {
    let to = at;
    while (next < hunks.length && hunks[next].from === at) {
      const h = hunks[next++];
      out.push(...h.insert);
      to = Math.max(to, h.to);
    }

    if (to > at) {
      at = to;
      continue;
    }

    if (at < B.length) {
      out.push(stored.get(at) ?? B[at]);
    }

    at++;
  }

  // One list must keep one bullet, or Markdown reads it as two.
  const bullet = T.map((b) => BULLET.exec(b.text)?.[1]).find(Boolean);
  const spelled = bullet ? out.map((b) => ({ ...b, text: b.text.replace(BULLET, `${bullet} `) })) : out;

  return join(spelled) + (theirs.endsWith('\n') ? '\n' : '');
}
