import type { ThreadMode } from '../../shared/events'

/** Tools that only make sense when the chat is producing documents: artifacts, flows, a2ui, canvases and Office files. */
const WORK_ONLY = /^(artifact_|flow_|a2ui_|html_)|^(write_docx|write_xlsx|write_pptx|edit_pptx)$/

/** The app's tools a chat of this mode gets. A coding chat keeps files, shell, jobs, web, browser, asking, memory and reading documents. */
export function toolsForMode<T extends { name: string }>(mode: ThreadMode, tools: T[]): T[] {
  return mode === 'code' ? tools.filter((t) => !WORK_ONLY.test(t.name)) : tools
}
