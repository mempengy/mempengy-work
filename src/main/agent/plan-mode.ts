import { randomUUID } from 'node:crypto';
import { interrupt } from '@langchain/langgraph';
import { createMiddleware, ToolMessage, tool } from 'langchain';
import { z } from 'zod';
import type { AskAnswer } from '../../shared/events';
import { PLAN_REFUSED_TOOLS, decide, type Context } from '../../shared/policy';
import { readOnlyCommand } from './read-only-shell';
import { isCompactionNote, typeOf } from './internal-messages';
import { textOf } from './messages';
import type { ToolConfig } from './tools/tool-helpers';

/** Tools that change something: files, commands, checks (which run project scripts) and Office files. Plan mode refuses them. */
export const CHANGES_THINGS = new Set(PLAN_REFUSED_TOOLS);

export const APPROVE = 'Approve and start';
export const KEEP_PLANNING = 'Keep planning';

export const PLAN_REFUSAL =
  'Plan mode is on, so nothing can be changed yet. Look around with the read-only tools (read_file, ls, search, find_files, the git_ tools, read-only shell commands such as ls, cat and git log, the web), write your plan as a message to the user (what you will change, in which files, in what order, how you will check it, and any risks or open questions), then call exit_plan to ask for approval once the user has no open question. You may keep notes or a design doc in an artifact.';

/** The refusal for a shell command in plan mode: what in it is not allowed, and the tool to use instead. */
export const bashRefusal = (reason: string, use?: string) =>
  `Plan mode is on, and this command is not read-only: ${reason}. ${use ? `${use} ` : ''}Plain reads work in bash (ls, cat, head, tail, wc, grep, find without -exec, git status, diff, log, show, blame), alone or joined with ; && || or |. Write your plan as a message to the user, then call exit_plan to ask for approval once the user has no open question.`;

/** A note added to each message while plan mode is on, so the agent knows without having to hit a refusal first. */
export const PLAN_NOTE =
  '[Mempengy] Plan mode is on for this chat: do not change anything yet. Explore with read-only tools, and write the plan as a message. Call exit_plan to ask the user to approve it only when the plan is ready: if they are asking something or still discussing it, answer and wait.';

const threadOf = (rt: { configurable?: { thread_id?: unknown }; config?: { configurable?: { thread_id?: unknown } } } | undefined): string | undefined => {
  const id = rt?.configurable?.thread_id ?? rt?.config?.configurable?.thread_id;

  return id ? String(id) : undefined;
};

/** How the result of `exit_plan` starts when the user did not approve. The guard looks for it in the chat's history. */
const NOT_APPROVED = 'The user did not approve the plan yet.';

export const ASKED_ALREADY =
  'The user has not approved the plan and has not written since. Do not call exit_plan now: reply to them in a message and end your turn.';

/** Whether the user turned the plan down and has sent no message since, so asking again would only bring the same card back. */
function isAwaitingReply(messages: Parameters<typeof typeOf>[0][]): boolean {
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i] as Parameters<typeof typeOf>[0] & { name?: string };
    if (typeOf(message) === 'human' && !isCompactionNote(message)) {
      return false;
    }

    if (typeOf(message) === 'tool' && message.name === 'exit_plan' && textOf(message.content).startsWith(NOT_APPROVED)) {
      return true;
    }
  }

  return false;
}

/** Refuses the tools that change things while the chat is in plan mode. It reads the flag on every call, so approving the plan takes effect at once, in the same run. */
export function planGuard(isPlanning: (threadId: string) => boolean) {
  return createMiddleware({
    name: 'planGuard',
    wrapToolCall: async (request, handler) => {
      const id = threadOf(request.runtime as never);
      if (id && isPlanning(id)) {
        const name = request.toolCall.name;
        const refuse = (content: string) => new ToolMessage({ content, tool_call_id: request.toolCall.id ?? randomUUID(), name, status: 'error' });
        if (name === 'exit_plan' && isAwaitingReply((request.state as { messages?: [] } | undefined)?.messages ?? [])) {
          return refuse(ASKED_ALREADY);
        }

        // Only `bash` may run, and only when the command reads.
        const verdict = name === 'bash' ? readOnlyCommand(String((request.toolCall.args as { command?: unknown } | undefined)?.command ?? '')) : null;
        const ctx: Context = {
          mode: 'ask',
          planning: true,
          sandboxOn: true,
          network: false,
          unsandboxed: !!(request.toolCall.args as { unsandboxed?: unknown } | undefined)?.unsandboxed,
          sensitivePath: false,
          readOnly: !!verdict?.ok,
          allowlisted: false,
          destructive: false,
          appGranted: false,
          needsComputerAccess: false
        };
        if (decide(name, 'code', ctx) === 'deny') {
          return refuse(verdict && !verdict.ok ? bashRefusal(verdict.reason, verdict.use) : PLAN_REFUSAL);
        }
      }

      return handler(request);
    }
  });
}

export interface PlanToolDeps {
  isPlanning: (threadId: string) => boolean;
  setPlanning: (threadId: string, on: boolean) => void;
}

/** Pauses the run on the question card; resumes with the user's answer. */
function askForApproval(summary: string, callId: string): AskAnswer | undefined {
  const questions = [
    {
      question: summary,
      header: 'Plan',
      isPlanApproval: true,
      options: [
        { label: APPROVE, description: 'Plan mode turns off and I start making the changes.' },
        { label: KEEP_PLANNING, description: 'Ask a question or change the plan.' }
      ],
      multiSelect: false
    }
  ];
  const reply = interrupt({ kind: 'ask_user', callId, questions }) as { answers: AskAnswer[] | null } | undefined;

  return reply?.answers?.[0];
}

/** Turns plan mode off when the plan was approved, and tells the model which it was. */
function settlePlan(deps: PlanToolDeps, threadId: string, answer: AskAnswer | undefined): string {
  if (answer?.selected.includes(APPROVE) && !answer.text?.trim()) {
    deps.setPlanning(threadId, false);

    return 'The user approved the plan. Plan mode is now off. Start implementing it, then run the checks.';
  }

  const words = answer?.text?.trim();

  const next = words
    ? `They said: ${words}\nPlan mode stays on. Answer them or revise the plan in a message, then end your turn.`
    : 'Plan mode stays on. Ask what they want to change or know, then end your turn.';

  return `${NOT_APPROVED} ${next} Do not call exit_plan again until the user has replied.`;
}

/** `exit_plan`: the agent asks the user to approve its plan. Approval turns plan mode off, so the same run can start working. */
export function planTools(deps: PlanToolDeps) {
  return [
    tool(
      async ({ summary }: { summary: string }, cfg: ToolConfig): Promise<string> => {
        const threadId = cfg?.configurable?.thread_id ? String(cfg.configurable.thread_id) : undefined;
        if (!threadId || !deps.isPlanning(threadId)) {
          return 'Plan mode is not on, so there is nothing to approve. Carry on with the work.';
        }

        const answer = askForApproval(summary, String(cfg?.toolCall?.id ?? randomUUID()));

        return settlePlan(deps, threadId, answer);
      },
      {
        name: 'exit_plan',
        description:
          'Ask the user to approve your plan so you can start making changes. Only in plan mode. First write the full plan as a message to the user. If they do not approve, reply in a message and end your turn; call this again only after they have replied and the plan is ready, not to follow an answer to their question. summary is a short (one to three sentences) description of it, shown on the approval card. Do not make any changes until this returns approval.',
        schema: z.object({ summary: z.string().min(1).describe('One to three sentences: what you will do.') })
      }
    )
  ];
}
