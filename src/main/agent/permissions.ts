import type { PermissionMode } from '../../shared/events'

const REVIEW = { allowedDecisions: ['approve', 'edit', 'reject'] as ('approve' | 'edit' | 'reject')[] }

/** Which tools wait for the user. File tools are already confined to the workspace. */
export function interruptFor(mode: PermissionMode, external: string[] = []): Record<string, typeof REVIEW> {
  if (mode === 'auto') return {}
  // Tools from MCP servers have effects we cannot see, so they wait in every mode but auto.
  const ext = Object.fromEntries(external.map((n) => [n, REVIEW]))
  // A note is kept across chats, so it waits too: text from a web page must not be able to plant one silently.
  if (mode === 'edits') return { bash: REVIEW, bash_start: REVIEW, memory_save: REVIEW, ...ext }
  return { bash: REVIEW, bash_start: REVIEW, write_file: REVIEW, edit_file: REVIEW, write_docx: REVIEW, write_xlsx: REVIEW, write_pptx: REVIEW, edit_pptx: REVIEW, memory_save: REVIEW, ...ext }
}
