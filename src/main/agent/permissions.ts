import type { PermissionMode, SandboxConfig, ThreadMode } from '../../shared/events';
import { TOOLS, alwaysAsks, categoryOf, decide, effectOf, mayAsk, offeredIn, planMayAsk, type Context } from '../../shared/policy';
import { readOnlyCommand } from './read-only-shell';
import { commandAllowed } from '../../shared/command-allow';
import { destructiveCommand } from '../../shared/destructive';
import { sensitivePath } from '../../shared/sensitive-paths';
import { callNeedsNetworkOk, chatNetworkAllowed } from './shell-network-approval';
import { LIST_GRANT, refusedApp } from '../../shared/computer';
import { granted } from '../computer/guard';

const REVIEW = { allowedDecisions: ['approve', 'edit', 'reject'] as ('approve' | 'edit' | 'reject')[] };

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
    args?: { command?: string; network?: boolean; unsandboxed?: boolean; file_path?: string; path?: string; app?: string };
  };
  runtime?: { configurable?: { thread_id?: unknown }; config?: { configurable?: { thread_id?: unknown } } };
}

type Review = typeof REVIEW & { when?: (request: ShellRequest) => boolean };

/**
 * Whether a shell call needs the user's OK in "edits" mode. A command that stays inside a working sandbox runs on its own;
 * one that leaves it (unsandboxed, or sandboxing is off) or asks for the network when that is not already allowed waits.
 */
export function shellNeedsApproval(sandbox: SandboxConfig, args: { network?: boolean; unsandboxed?: boolean }, threadId?: string): boolean {
  if (!sandbox.enabled || args?.unsandboxed) {
    return true;
  }

  if (args?.network && !sandbox.network && !chatNetworkAllowed(threadId)) {
    return true;
  }

  return false;
}

interface CallToReview {
  mode: PermissionMode;
  tool: string;
  request: ShellRequest;
  sandbox: SandboxConfig;
}

/** Whether the call asks for a network the sandbox does not give it, and nobody has said yes yet. */
function needsNetworkOk({ request, sandbox }: CallToReview, threadId: string | undefined): boolean {
  return !!request?.toolCall?.args?.network && !sandbox.network && callNeedsNetworkOk(threadId, request?.toolCall?.id);
}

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
    unsandboxed: !!args.unsandboxed,
    sensitivePath: sensitivePath(args.file_path ?? args.path),
    readOnly: tool === 'bash' && readOnlyCommand(command).ok,
    allowlisted: commandAllowed(tool, args, allowed(threadId)),
    destructive: categoryOf(tool) === 'command' && !!destructiveCommand(command),
    appGranted: granted(threadId, tool === 'computer_list' ? LIST_GRANT : String(args.app ?? ''))
  };
}

/** The tools a chat of this kind is offered. Computer tools are not in every build of the agent, and the approval middleware should only list what is. */
function listedTools(chat: ThreadMode, computer: boolean): string[] {
  return Object.keys(TOOLS).filter((tool) => {
    const effect = effectOf(tool);

    return offeredIn(tool, chat) && (computer || (effect !== 'screen-read' && effect !== 'computer-act'));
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
    computer = false
  }: {
    external?: string[];
    sandbox?: SandboxConfig;
    allowed?: (threadId: string | undefined) => string[];
    chat?: ThreadMode;
    isPlanning?: (threadId: string) => boolean;
    computer?: boolean;
  } = {}
): Record<string, Review> {
  const planAware = chat === 'code' && !!isPlanning;
  const needs = (effect: ReturnType<typeof effectOf>) => mayAsk(effect, mode) || (planAware && planMayAsk(effect));
  const review = (tool: string, effect: ReturnType<typeof effectOf>): Review => {
    const asks = (request: ShellRequest) =>
      decide(tool, chat, contextOf({ mode, tool, request, sandbox }, allowed, planAware ? isPlanning : undefined)) === 'ask';
    // A call on an app that is off limits shows no card: the tool itself refuses it.
    if ((effect === 'screen-read' || effect === 'computer-act') && tool !== 'computer_list') {
      return { ...REVIEW, when: (request: ShellRequest) => !refusedApp(request.toolCall?.args?.app) && asks(request) };
    }

    return alwaysAsks(effect, mode) && !planAware ? REVIEW : { ...REVIEW, when: asks };
  };

  const out: Record<string, Review> = {};
  for (const tool of listedTools(chat, computer)) {
    const effect = effectOf(tool);
    if (needs(effect)) {
      out[tool] = review(tool, effect);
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
