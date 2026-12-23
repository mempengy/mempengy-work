import { z } from 'zod';
import { A2UI_COMPONENT_TYPES } from '../../../shared/a2ui';

/** The arguments more than one artifact tool takes. */

export const authorArg = z
  .string()
  .optional()
  .describe(
    'Who the artifact is by, when that is not you: "user" if the content is the user\'s own (they wrote or dictated it and you are only putting it in place), or the name of the huddle member whose work it is. Leave out when you wrote it.'
  );

export const replaceArg = z.boolean().optional().describe('Only when the user asked to start over: replace the artifact that already has this title.');
/** Titles are shown as written, so a tag or an escape in one would be read as such. */
export const titleArg = (what: string) => z.string().describe(`${what}. Plain text: write characters such as "&" as they are, with no HTML tags or escapes.`);

export const baseVersionArg = z
  .number()
  .int()
  .optional()
  .describe('The version you read (artifact_read shows it). Pass it whenever you replace the whole text, so changes made since are kept or reported.');

export const idArg = z.number().optional().describe('Artifact id from artifact_list. Required when the chat has more than one artifact.');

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

export const a2uiComponentArg = z.object({
  id: z.string().describe('Unique component id'),
  type: z.enum(A2UI_COMPONENT_TYPES as unknown as [string, ...string[]]).describe('Allowed catalog component type'),
  children: z.array(z.string()).optional().describe('Child component ids (for Column, Row, Grid, Card, Tabs)'),
  props: z
    .record(z.string(), z.unknown())
    .optional()
    .describe('Component props; string values starting with @ read from the surface data model (e.g. "@user.name")'),
  action: z.string().optional().describe('Optional action name for interactive controls (e.g. Button)')
});
