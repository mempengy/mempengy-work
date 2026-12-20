import type { ThreadMode } from '../../shared/events'

/** Tools for working on code. A work chat does not get them. */
const CODE_ONLY = new Set(['search', 'find_files', 'multi_edit', 'git_status', 'git_diff', 'git_log', 'git_show', 'git_blame', 'git_add', 'git_commit', 'git_switch', 'spawn_worker', 'worker_status', 'worker_merge', 'worker_discard', 'run_checks', 'exit_plan', 'symbols', 'definition', 'references', 'propose_instructions'])

/** The app's tools a chat of this mode gets. A coding chat has all of them (including artifacts and Office files, for design docs and reports) plus the code tools; a work chat has everything but the code tools. */
export function toolsForMode<T extends { name: string }>(mode: ThreadMode, tools: T[]): T[] {
  return mode === 'code' ? tools : tools.filter((t) => !CODE_ONLY.has(t.name))
}
