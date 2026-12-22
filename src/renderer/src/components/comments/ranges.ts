/** Find `quote` inside root's text nodes, one Range per line of the quote. */
export function rangesFor(root: HTMLElement, quote: string): Range[] {
  const nodes: { n: Text; start: number }[] = [];
  let all = '';
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
    nodes.push({ n: node, start: all.length });
    all += node.data;
  }

  const at = (offset: number) => {
    for (let i = nodes.length - 1; i >= 0; i--) {
      if (offset >= nodes[i].start) {
        return { n: nodes[i].n, off: offset - nodes[i].start };
      }
    }

    return null;
  };

  const out: Range[] = [];
  for (const piece of quote
    .split(/\n+/)
    .map((part) => part.trim())
    .filter(Boolean)) {
    const i = all.indexOf(piece);
    if (i < 0) {
      continue;
    }

    const start = at(i);
    const end = at(i + piece.length - 1);
    if (!start || !end) {
      continue;
    }

    const range = document.createRange();
    range.setStart(start.n, start.off);
    range.setEnd(end.n, end.off + 1);
    out.push(range);
  }

  return out;
}
