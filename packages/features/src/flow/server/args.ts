import { z } from 'zod';

/** The arguments of the flow tools: a node, an edge, and one change to a flow. */
export const flowNodeArg = z.object({
  id: z.string().describe('Unique node id'),
  label: z.string().describe('Short visible label'),
  type: z.enum(['default', 'input', 'output', 'decision']).optional().describe('Visual role of the node'),
  description: z.string().optional().describe('Optional short subtitle inside the node')
});

export const flowEdgeArg = z.object({
  source: z.string().describe('Source node id'),
  target: z.string().describe('Target node id'),
  label: z.string().optional().describe('Optional label on the edge'),
  animated: z.boolean().optional()
});

export const flowOpArg = z.discriminatedUnion('op', [
  z.object({ op: z.literal('add_node'), node: flowNodeArg.describe('A new node with an id no other node has') }),
  z.object({
    op: z.literal('update_node'),
    id: z.string().describe('Id of the node to change'),
    changes: flowNodeArg.omit({ id: true }).partial().describe('The fields to set; others stay as they are')
  }),
  z.object({ op: z.literal('remove_node'), id: z.string().describe('Id of the node to remove; its edges go too') }),
  z.object({ op: z.literal('add_edge'), edge: flowEdgeArg }),
  z.object({ op: z.literal('remove_edge'), source: z.string(), target: z.string().describe('The edge to remove, by its two ends') })
]);
