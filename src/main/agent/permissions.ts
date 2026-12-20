import type { PermissionMode, SandboxConfig } from '../../shared/events'
import { chatNetworkAllowed } from './chat-network'

const REVIEW = { allowedDecisions: ['approve', 'edit', 'reject'] as ('approve' | 'edit' | 'reject')[] }

/** The thread a tool call belongs to, as the middleware's runtime reports it. */
function threadOf(request: ShellRequest): string | undefined {
  const rt = request.runtime
  const id = rt?.configurable?.thread_id ?? rt?.config?.configurable?.thread_id
  return id ? String(id) : undefined
}

/** What the approval middleware hands a `when` predicate: the call, and the runtime it runs in. */
interface ShellRequest {
  toolCall?: { args?: { network?: boolean; unsandboxed?: boolean } }
  runtime?: { configurable?: { thread_id?: unknown }; config?: { configurable?: { thread_id?: unknown } } }
}

type Review = typeof REVIEW & { when?: (request: ShellRequest) => boolean }

/**
 * Whether a shell call needs the user's OK in "edits" mode. A command that stays inside a working sandbox runs on its own;
 * one that leaves it (unsandboxed, or sandboxing is off) or asks for the network when that is not already allowed waits.
 */
export function shellNeedsApproval(sandbox: SandboxConfig, args: { network?: boolean; unsandboxed?: boolean }, threadId?: string): boolean {
  if (!sandbox.enabled || args?.unsandboxed) return true
  if (args?.network && !sandbox.network && !chatNetworkAllowed(threadId)) return true
  return false
}

/** Which tools wait for the user. File tools are already confined to the workspace. */
export function interruptFor(mode: PermissionMode, external: string[] = [], sandbox: SandboxConfig = { enabled: true, network: true }): Record<string, Review> {
  if (mode === 'auto') return {}
  // Tools from MCP servers have effects we cannot see, so they wait in every mode but auto.
  const ext = Object.fromEntries(external.map((n) => [n, REVIEW]))
  // A note is kept across chats, so it waits too: text from a web page must not be able to plant one silently.
  if (mode === 'edits') {
    const shell = { ...REVIEW, when: (request: ShellRequest) => shellNeedsApproval(sandbox, request?.toolCall?.args ?? {}, threadOf(request)) }
    return { bash: shell, bash_start: shell, run_checks: shell, memory_save: REVIEW, ...ext }
  }
  return { bash: REVIEW, bash_start: REVIEW, run_checks: REVIEW, write_file: REVIEW, edit_file: REVIEW, multi_edit: REVIEW, write_docx: REVIEW, write_xlsx: REVIEW, memory_save: REVIEW, ...ext }
}
