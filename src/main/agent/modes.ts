import type { ThreadMode } from '../../shared/events'

/** Tools that only make sense when the chat is producing documents: artifacts, flows, a2ui, canvases and Office files. */
const WORK_ONLY = /^(artifact_|flow_|a2ui_|html_)|^(write_docx|write_xlsx|write_pptx|edit_pptx)$/

/** Tools for working on code. A work chat does not get them. */
const CODE_ONLY = new Set(['search', 'find_files', 'multi_edit'])

/** The app's tools a chat of this mode gets. A coding chat keeps files, shell, jobs, web, browser, asking, memory and reading documents, and adds search and multi-edit. */
export function toolsForMode<T extends { name: string }>(mode: ThreadMode, tools: T[]): T[] {
  return mode === 'code' ? tools.filter((t) => !WORK_ONLY.test(t.name)) : tools.filter((t) => !CODE_ONLY.has(t.name))
}
