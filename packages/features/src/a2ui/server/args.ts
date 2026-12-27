import { z } from 'zod';
import { A2UI_COMPONENT_TYPES } from '@mempengy/shared/features/a2ui/common/surface';

/** One component of a surface, as the model writes it. */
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
