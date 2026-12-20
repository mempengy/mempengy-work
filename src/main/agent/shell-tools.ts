import { tool } from 'langchain'
import { z } from 'zod'
import { chatNetworkAllowed } from './chat-network'
import { scrubbedEnv, type BlockedHint, type SandboxManager, type SandboxSettings } from '../sandbox'

export interface ShellCommandArgs {
  command: string
  network?: boolean
  unsandboxed?: boolean
}

/** Gives a command network access without asking when the user allowed it for this chat. */
export function withChatNetwork<T extends ShellCommandArgs>(threadId: string | undefined, sandbox: SandboxSettings, args: T): T {
  return sandbox.enabled && !sandbox.network && !args.unsandboxed && chatNetworkAllowed(threadId) ? { ...args, network: true } : args
}

export function blockedHintMessage(hint: BlockedHint | undefined): string {
  if (hint === 'network') return '\n[Blocked by sandbox: network access is disabled. If this command needs network access, retry with network: true (the user may be asked to approve it).]'
  if (hint === 'filesystem') return '\n[Blocked by sandbox: access outside the workspace or to protected files is not permitted. Work inside the workspace, or retry with unsandboxed: true (the user may be asked to approve it).]'
  if (hint === 'sandbox') return '\n[Sandbox error: check sandbox settings or retry with unsandboxed: true (the user may be asked to approve it).]'
  return ''
}

export interface ShellToolDeps {
  sandboxManager: SandboxManager
  getSandboxSettings: () => SandboxSettings
  rootOf: (threadId: string) => string | null
}

/**
 * Custom `execute` tool replacing deepagents's built-in unsandboxed LocalShellBackend execute tool.
 * Runs inside the configured SandboxProvider with optional per-command escalation flags.
 */
export function shellTools(deps: ShellToolDeps) {
  return [
    tool(
      async (input: ShellCommandArgs, cfg: any): Promise<string> => {
        const threadId = cfg?.configurable?.thread_id
        const cwd = cfg?.configurable?.workspace ?? (threadId ? deps.rootOf(String(threadId)) : null)
        if (!cwd) return 'Error: This chat has no working folder.'
        if (!input.command || typeof input.command !== 'string') return 'Error: Command must be a non-empty string.'

        const sandbox = deps.getSandboxSettings()
        const args = withChatNetwork(threadId ? String(threadId) : undefined, sandbox, input)

        const result = await deps.sandboxManager.execute(
          { command: args.command, cwd, env: scrubbedEnv(), timeoutSec: 60 },
          cwd,
          sandbox,
          { network: args.network, unsandboxed: args.unsandboxed }
        )
        const parts = [result.output]
        if (result.exitCode !== null) {
          parts.push(`\n[Command ${result.exitCode === 0 ? 'succeeded' : 'failed'} with exit code ${result.exitCode}]`)
        }
        if (result.truncated) parts.push('\n[Output was truncated due to size limits]')
        parts.push(blockedHintMessage(result.blockedHint))
        return parts.join('')
      },
      {
        name: 'bash',
        description:
          'Run a shell command in the workspace folder. Commands run in a sandbox with writes limited to the workspace and network access disabled by default. Set network: true only when a command genuinely needs network access. Set unsandboxed: true only if a command cannot work inside the sandbox. The user may be asked to approve either. For long-running commands or servers use bash_start instead.',
        schema: z.object({
          command: z.string().describe('The shell command to execute'),
          network: z.boolean().optional().describe('Request network access for this single command (default false). The user may be asked to approve it when network is disabled.'),
          unsandboxed: z.boolean().optional().describe('Request running outside the sandbox for this single command (default false). The user may be asked to approve it when the sandbox is enabled.')
        })
      }
    )
  ]
}
