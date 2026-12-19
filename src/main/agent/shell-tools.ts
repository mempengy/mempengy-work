import { interrupt } from '@langchain/langgraph'
import { tool } from 'langchain'
import { z } from 'zod'
import type { Decision, PermissionMode } from '../../shared/events'
import { scrubbedEnv, type BlockedHint, type SandboxManager, type SandboxSettings } from '../sandbox'

export interface ShellCommandArgs {
  command: string
  network?: boolean
  unsandboxed?: boolean
}

export interface EscalationContext {
  name: string
  args: Record<string, unknown>
  callId: string
  permissionMode: PermissionMode
  sandbox: SandboxSettings
}

/** True when a command requests privileges above the current global sandbox settings. */
export function needsEscalation(args: Pick<ShellCommandArgs, 'network' | 'unsandboxed'>, sandbox: SandboxSettings): 'unsandboxed' | 'network' | null {
  if (sandbox.enabled && args.unsandboxed) return 'unsandboxed'
  if (sandbox.enabled && !sandbox.network && args.network) return 'network'
  return null
}

/**
 * In `auto` mode, normal sandboxed commands run without prompting. Commands requesting network access
 * (while global network is off) or unsandboxed execution (while sandbox is on) still pause for approval.
 * In `ask` / `edits` modes, HITL middleware already paused the call once, so this never double-prompts.
 */
export function confirmEscalationIfNeeded<T extends ShellCommandArgs>(ctx: EscalationContext, typedArgs: T): { rejected?: string; args: T } {
  if (ctx.permissionMode !== 'auto') return { args: typedArgs }
  const reason = needsEscalation(typedArgs, ctx.sandbox)
  if (!reason) return { args: typedArgs }
  const description =
    reason === 'unsandboxed'
      ? 'This command requests running outside the sandbox with your full user permissions.'
      : 'This command requests network access for this single run.'
  const reply = interrupt({
    actionRequests: [{ id: ctx.callId, name: ctx.name, args: ctx.args, description }],
    reviewConfigs: [{ allowedDecisions: ['approve', 'edit', 'reject'] }]
  }) as { decisions?: Decision[] } | undefined
  const decision = reply?.decisions?.[0]
  if (!decision || decision.type === 'reject') {
    return { rejected: decision?.type === 'reject' && decision.message ? decision.message : 'Rejected by the user.', args: typedArgs }
  }
  if (decision.type === 'edit') {
    const edited = decision.args as Partial<T>
    return {
      args: {
        ...typedArgs,
        ...edited,
        command: typeof edited.command === 'string' ? edited.command : typedArgs.command,
        network: typeof edited.network === 'boolean' ? edited.network : typedArgs.network,
        unsandboxed: typeof edited.unsandboxed === 'boolean' ? edited.unsandboxed : typedArgs.unsandboxed
      }
    }
  }
  return { args: typedArgs }
}

export function blockedHintMessage(hint: BlockedHint | undefined): string {
  if (hint === 'network') return '\n[Blocked by sandbox: network access is disabled. If this command needs network access, retry with network: true to ask the user for permission.]'
  if (hint === 'filesystem') return '\n[Blocked by sandbox: access outside the workspace or to protected files is not permitted. Work inside the workspace, or retry with unsandboxed: true to ask the user for permission.]'
  if (hint === 'sandbox') return '\n[Sandbox error: check sandbox settings or retry with unsandboxed: true to ask the user for permission.]'
  return ''
}

export interface ShellToolDeps {
  sandboxManager: SandboxManager
  getSandboxSettings: () => SandboxSettings
  getPermissionMode: () => PermissionMode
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
        if (!cwd) return 'Error: This task has no working folder.'
        if (!input.command || typeof input.command !== 'string') return 'Error: Command must be a non-empty string.'

        const sandbox = deps.getSandboxSettings()
        const permissionMode = deps.getPermissionMode()
        const callId = String(cfg?.toolCall?.id ?? `exec-${Date.now()}`)
        const check = confirmEscalationIfNeeded(
          { name: 'bash', args: { ...input }, callId, permissionMode, sandbox },
          input
        )
        if (check.rejected) return `Command not run: ${check.rejected}`
        const args = check.args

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
          'Run a shell command in the workspace folder. Commands run in a sandbox with writes limited to the workspace and network access disabled by default. Set network: true only when a command genuinely needs network access (asks the user for permission). Set unsandboxed: true only if a command cannot work inside the sandbox (asks the user for permission). For long-running commands or servers use bash_start instead.',
        schema: z.object({
          command: z.string().describe('The shell command to execute'),
          network: z.boolean().optional().describe('Request network access for this single command (default false). Asks the user for permission when network is disabled.'),
          unsandboxed: z.boolean().optional().describe('Request running outside the sandbox for this single command (default false). Asks the user for permission when the sandbox is enabled.')
        })
      }
    )
  ]
}
