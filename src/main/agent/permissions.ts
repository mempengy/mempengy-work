import type { PermissionMode, SandboxConfig, ThreadMode } from '../../shared/events';
import { TOOLS, alwaysAsks, categoryOf, decide, effectOf, mayAsk, offeredIn, planMayAsk, type Context } from '../../shared/policy';
import { readOnlyCommand } from './read-only-shell';
import { commandAllowed } from '../../shared/command-allow';
import { destructiveCommand } from '../../shared/destructive';
import { sensitivePath } from '../../shared/sensitive-paths';
import { NetworkApprovals } from './network-approvals';
import type { AgentExtension } from './extension';
import { highRiskApps, isOffLimitsApp, LIST_GRANT, REQUEST_ACCESS } from '../../shared/computer';
import type { ComputerAccess } from '../computer/access';
import { granted } from '../computer/guard';

const COMPUTER_EFFECTS = ['screen-read', 'computer-act', 'computer-access'];

const REVIEW = { allowedDecisions: ['approve', 'edit', 'reject'] as ('approve' | 'edit' | 'reject')[] };
/** For changes to skills, plugins and connectors: what runs is exactly what was asked, so there is nothing to edit. */
const ALLOW_OR_DENY = { allowedDecisions: ['approve', 'reject'] as ('approve' | 'edit' | 'reject')[] };

/** The thread a tool call belongs to, as the middleware's runtime reports it. */
function threadOf(request: ShellRequest): string | undefined {
  const rt = request.runtime;
  const id = rt?.configurable?.thread_id ?? rt?.config?.configurable?.thread_id;

  return id ? String(id) : undefined;
}

/** What the approval middleware hands a `when` predicate: the call, and the runtime it runs in. */
interface ShellRequest {
  toolCall?: {
    id?: string;
    name?: string;
    args?: {
      command?: string;
      network?: boolean;
      listen?: boolean;
      unsandboxed?: boolean;
      file_path?: string;
      path?: string;
      app?: string;
      high_risk_apps?: unknown;
    };
  };
  state?: { messages?: unknown[] };
  runtime?: {
    configurable?: { thread_id?: unknown; ls_agent_type?: unknown };
    config?: { configurable?: { thread_id?: unknown; ls_agent_type?: unknown } };
  };
}

type Review = typeof REVIEW & { when?: (request: ShellRequest) => boolean };

interface CallToReview {
  mode: PermissionMode;
  tool: string;
  request: ShellRequest;
  sandbox: SandboxConfig;
  networkApprovals: NetworkApprovals;
  computerAccess?: Pick<ComputerAccess, 'needsCard' | 'hold'>;
}

/** Whether the call asks for a network the sandbox does not give it, and nobody has said yes yet. */
function needsNetworkOk({ request, sandbox, networkApprovals }: CallToReview, threadId: string | undefined): boolean {
  return !!request?.toolCall?.args?.network && !sandbox.network && networkApprovals.needsApproval(threadId, request?.toolCall?.id);
}

/** Whether the call asks to accept connections the sandbox would refuse, and nobody has said yes yet. */
function needsListenOk({ request, sandbox, networkApprovals }: CallToReview, threadId: string | undefined): boolean {
  const args = request?.toolCall?.args;
  // Only `bash_start` takes the flag, and network or no sandbox already includes it.
  const isAsking = !!args?.listen && !args.network && !args.unsandboxed && sandbox.enabled && !sandbox.network;

  return isAsking && networkApprovals.needsListenApproval(threadId, request?.toolCall?.id);
}

/** Whether this call asks for the computer and the user has to answer. */
function needsAccessOk({ tool, request, computerAccess }: CallToReview, threadId: string | undefined): boolean {
  return tool === REQUEST_ACCESS && !!computerAccess?.needsCard(threadId, request?.toolCall?.id, highRiskApps(request?.toolCall?.args?.high_risk_apps));
}

/** Whether the tool will turn this call down anyway, so a card would ask about nothing. */
function isRefusedAnyway(tool: string, request: ShellRequest, isSureToFail: AgentExtension['isSureToFail']): boolean {
  const threadId = threadOf(request);
  if (!threadId || !isSureToFail) {
    return false;
  }

  const lastMessage = request.state?.messages?.at(-1) as { tool_calls?: { name: string }[] } | undefined;
  const stepToolNames = lastMessage?.tool_calls?.map((call) => call.name) ?? [tool];

  return isSureToFail(threadId, { name: tool, args: request.toolCall?.args ?? {}, stepToolNames });
}

/** Whether a sub-agent made the call. */
const fromSubagent = (request: ShellRequest) =>
  (request.runtime?.configurable?.ls_agent_type ?? request.runtime?.config?.configurable?.ls_agent_type) === 'subagent';

/** The facts the policy needs about one call, read from its arguments and the chat's settings. */
function contextOf(call: CallToReview, allowed: (threadId: string | undefined) => string[], isPlanning?: (threadId: string) => boolean): Context {
  const { mode, tool, request, sandbox } = call;
  const args = request?.toolCall?.args ?? {};
  const threadId = threadOf(request);
  const command = String(args.command ?? '');

  return {
    mode,
    planning: !!threadId && !!isPlanning?.(threadId),
    sandboxOn: sandbox.enabled,
    network: needsNetworkOk(call, threadId),
    listen: tool === 'bash_start' && needsListenOk(call, threadId),
    unsandboxed: !!args.unsandboxed,
    sensitivePath: sensitivePath(args.file_path ?? args.path),
    readOnly: tool === 'bash' && readOnlyCommand(command).ok,
    allowlisted: commandAllowed(tool, args, allowed(threadId)),
    destructive: categoryOf(tool) === 'command' && !!destructiveCommand(command),
    appGranted: granted(threadId, tool === 'computer_list' ? LIST_GRANT : String(args.app ?? '')),
    needsComputerAccess: needsAccessOk(call, threadId)
  };
}

/** The tools a chat of this kind is offered. Computer tools are not in every build of the agent, and the approval middleware should only list what is. */
function listedTools(chat: ThreadMode, computer: boolean): string[] {
  return Object.keys(TOOLS).filter((tool) => {
    const effect = effectOf(tool);

    return offeredIn(tool, chat) && (computer || !COMPUTER_EFFECTS.includes(effect));
  });
}

/**
 * Which tools wait for the user, read from the policy table. File tools are already confined to the workspace.
 * With `isPlanning` (code chats), a call that plan mode refuses does not ask: the plan guard refuses it, so no card shows for it.
 */
export function interruptFor(
  mode: PermissionMode,
  {
    external = [],
    sandbox = { enabled: true, network: false },
    allowed = () => [],
    chat = 'code',
    isPlanning,
    computer = false,
    networkApprovals = new NetworkApprovals(),
    computerAccess,
    isSureToFail
  }: {
    external?: string[];
    sandbox?: SandboxConfig;
    allowed?: (threadId: string | undefined) => string[];
    chat?: ThreadMode;
    isPlanning?: (threadId: string) => boolean;
    computer?: boolean;
    networkApprovals?: NetworkApprovals;
    computerAccess?: Pick<ComputerAccess, 'needsCard' | 'hold'>;
    isSureToFail?: AgentExtension['isSureToFail'];
  } = {}
): Record<string, Review> {
  const planAware = chat === 'code' && !!isPlanning;
  const needs = (effect: ReturnType<typeof effectOf>) => mayAsk(effect, mode) || (planAware && planMayAsk(effect));
  const review = (tool: string, effect: ReturnType<typeof effectOf>): Review => {
    const asks = (request: ShellRequest) => {
      const context = contextOf({ mode, tool, request, sandbox, networkApprovals, computerAccess }, allowed, planAware ? isPlanning : undefined);
      if (context.needsComputerAccess) {
        computerAccess?.hold(threadOf(request), request.toolCall?.id);
      }

      if (context.network || context.listen) {
        networkApprovals.hold(threadOf(request), request.toolCall?.id);
      }

      return decide(tool, chat, context) === 'ask';
    };

    // A call on an app that is off limits shows no card: the tool itself refuses it.
    if ((effect === 'screen-read' || effect === 'computer-act') && tool !== 'computer_list') {
      return { ...REVIEW, when: (request: ShellRequest) => !isOffLimitsApp(request.toolCall?.args?.app) && asks(request) };
    }

    // A sub-agent may not change these, and the tool refuses it, so it shows no card.
    if (effect === 'customize' || effect === 'install') {
      return { ...ALLOW_OR_DENY, when: (request: ShellRequest) => !fromSubagent(request) && asks(request) };
    }

    return alwaysAsks(effect, mode) && !planAware ? REVIEW : { ...REVIEW, when: asks };
  };

  const skippingRefused = (tool: string, { when, ...rest }: Review): Review => ({
    ...rest,
    when: (request: ShellRequest) => !isRefusedAnyway(tool, request, isSureToFail) && (when?.(request) ?? true)
  });

  const out: Record<string, Review> = {};
  for (const tool of listedTools(chat, computer)) {
    const effect = effectOf(tool);
    if (needs(effect)) {
      out[tool] = isSureToFail ? skippingRefused(tool, review(tool, effect)) : review(tool, effect);
    }
  }

  // Tools from MCP servers have effects we cannot see.
  if (needs('external')) {
    for (const toolName of external) {
      out[toolName] = review(toolName, 'external');
    }
  }

  return out;
}
