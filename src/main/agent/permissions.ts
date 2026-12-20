import type { PermissionMode, SandboxConfig } from '../../shared/events'
import { commandAllowed } from '../../shared/command-allow'
import { sensitivePath } from '../../shared/sensitive-paths'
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
  toolCall?: { name?: string; args?: { command?: string; network?: boolean; unsandboxed?: boolean; file_path?: string; path?: string } }
  runtime?: { configurable?: { thread_id?: unknown }; config?: { configurable?: { thread_id?: unknown } } }
}

/** Git commands that change the repository wait in every mode but auto. */
const GIT_WRITES = { git_add: REVIEW, git_commit: REVIEW, git_switch: REVIEW, spawn_worker: REVIEW, worker_merge: REVIEW, worker_discard: REVIEW, propose_instructions: REVIEW }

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
export function interruptFor(mode: PermissionMode, external: string[] = [], sandbox: SandboxConfig = { enabled: true, network: true }, allowed: (threadId: string | undefined) => string[] = () => []): Record<string, Review> {
  if (mode === 'auto') return {}
  // Tools from MCP servers have effects we cannot see, so they wait in every mode but auto.
  const ext = Object.fromEntries(external.map((n) => [n, REVIEW]))
  // A note is kept across chats, so it waits too: text from a web page must not be able to plant one silently.
  if (mode === 'edits') {
    const shell = { ...REVIEW, when: (request: ShellRequest) => shellNeedsApproval(sandbox, request?.toolCall?.args ?? {}, threadOf(request)) }
    // File edits run on their own, except into files that later run as commands or hold secrets.
    const file = { ...REVIEW, when: (request: ShellRequest) => sensitivePath(request?.toolCall?.args?.file_path ?? request?.toolCall?.args?.path) }
    return { bash: shell, bash_start: shell, run_checks: shell, write_file: file, edit_file: file, multi_edit: file, ...GIT_WRITES, memory_save: REVIEW, ...ext }
  }
  // A command the user chose to always allow in this project runs without asking, as long as the sandbox is on.
  const unlessAllowed = (tool: string): Review => ({ ...REVIEW, when: (request: ShellRequest) => !(sandbox.enabled && commandAllowed(tool, request?.toolCall?.args, allowed(threadOf(request)))) })
  return { bash: unlessAllowed('bash'), bash_start: unlessAllowed('bash_start'), run_checks: unlessAllowed('run_checks'), write_file: REVIEW, edit_file: REVIEW, multi_edit: REVIEW, ...GIT_WRITES, write_docx: REVIEW, write_xlsx: REVIEW, memory_save: REVIEW, ...ext }
}
