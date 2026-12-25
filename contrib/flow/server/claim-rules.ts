import type { PartRules } from '../../../src/main/agent/tools/claim-rules';
import { placeless } from '../../../src/main/agent/tools/claim-rules';
import { NO_BLOCK } from '../../../src/shared/block-ids';
import { parseFlow } from '../common/flow';

function flowNodeIds(markdown: string): string[] {
  try {
    return parseFlow(markdown).nodes.map((node) => node.id);
  } catch {
    return [];
  }
}

/** A node with its edges, as text to compare. */
function nodeText(markdown: string, id: string): string {
  try {
    const { nodes, edges } = parseFlow(markdown);
    const node = nodes.find((candidate) => candidate.id === id);

    return JSON.stringify([node && { ...node, x: undefined, y: undefined }, edges.filter((edge) => edge.source === id || edge.target === id)]);
  } catch {
    return markdown;
  }
}

/** A diagram's parts are its nodes, each with the edges that touch it. */
export const flowPartRules: PartRules = {
  describe: ({ markdown }) => ['page', ...flowNodeIds(markdown).map((id) => `node:${id}`)].join(', '),
  find(part, { markdown }) {
    const node = /^node:\s*(.+)$/i.exec(part)?.[1];

    return node && flowNodeIds(markdown).includes(node) ? placeless(`node:${node}`) : null;
  },
  changed: (before, after) =>
    flowNodeIds(after)
      .filter((id) => nodeText(before, id) !== nodeText(after, id))
      .map((id) => ({ part: `node:${id}`, blockId: NO_BLOCK })),
  changesPart(part, before, after) {
    const node = part.startsWith('node:') ? part.slice('node:'.length) : null;

    return node === null ? undefined : nodeText(before, node) !== nodeText(after, node);
  }
};
