import type { ThreadMode } from '@mempengy/shared/events';
import { CODE_ONLY_TOOLS } from '@mempengy/shared/policy';

/** Tools for working on code. A work chat does not get them. Derived from the policy table. */
const CODE_ONLY = new Set(CODE_ONLY_TOOLS);

/** The app's tools a chat of this mode gets. A coding chat has all of them (including artifacts and Office files, for design docs and reports) plus the code tools; a work chat has everything but the code tools. */
export function toolsForMode<TTool extends { name: string }>(mode: ThreadMode, tools: TTool[]): TTool[] {
  return mode === 'code' ? tools : tools.filter((tool) => !CODE_ONLY.has(tool.name));
}
