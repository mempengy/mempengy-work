import { createHash } from 'node:crypto'
import type { SandboxConfig, PermissionMode } from '../../shared/events'

/**
 * Everything an agent is built from. Two runs with the same inputs share one agent; change any input and the next run builds
 * a new one. What is not here (API keys, provider addresses, connected servers, skill files) is handled by the stores that own
 * it, which announce a change when it happens.
 */
export interface AgentInputs {
  workspace: string
  model: string
  variant: string
  contextLimit: number
  permission: PermissionMode
  sandbox: SandboxConfig
  externalTools: string[]
  /** Standing instructions, the project's instructions and memory, as they will appear in the prompt. */
  instructions: string
  skillSources: string[]
}

export function agentKey(i: AgentInputs): string {
  const stable = [i.workspace, i.model, i.variant, i.contextLimit, i.permission, !!i.sandbox.enabled, !!i.sandbox.network, i.externalTools, i.instructions, i.skillSources]
  return createHash('sha256').update(JSON.stringify(stable)).digest('hex')
}
