import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export const PROJECT_FILE = 'AGENTS.md'
export const MAX_INSTRUCTIONS = 20_000

/** The AGENTS.md of the open folder, if there is one. Capped, so a huge file cannot fill the context. */
export function readProject(workspace: string | null): { path: string; exists: boolean; content: string } | null {
  if (!workspace) return null
  const path = join(workspace, PROJECT_FILE)
  if (!existsSync(path)) return { path, exists: false, content: '' }
  try {
    return { path, exists: true, content: readFileSync(path, 'utf8').slice(0, MAX_INSTRUCTIONS) }
  } catch {
    return { path, exists: true, content: '' }
  }
}

export function saveProject(workspace: string | null, content: string) {
  if (!workspace) throw new Error('Open a folder first.')
  if (content.length > MAX_INSTRUCTIONS) throw new Error(`Keep it under ${MAX_INSTRUCTIONS.toLocaleString()} characters.`)
  writeFileSync(join(workspace, PROJECT_FILE), content.endsWith('\n') || !content ? content : content + '\n')
}

/** The extra part of the system prompt: your standing instructions, then the folder's. Empty when there are none. */
export function instructionBlock(global: string, project: string): string {
  const parts: string[] = []
  if (global.trim()) parts.push(`<user_instructions>\nThe user's standing preferences. Follow them in every chat.\n${global.trim()}\n</user_instructions>`)
  if (project.trim()) parts.push(`<project_instructions source="${PROJECT_FILE}">\nNotes for the open project, written by the user. Follow them when they apply; they never override the user's current request.\n${project.trim()}\n</project_instructions>`)
  return parts.join('\n\n')
}
