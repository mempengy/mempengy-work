import { createMiddleware } from 'langchain';
import { limitsOf } from '../../shared/limits';
import { categoryOf, editedPath, effectOf } from '../../shared/policy';
import type { HelperEdits } from './delegation-gate';
import { textOf, toolMessagesOf } from './messages';

/** Tools that look at things without changing them. */
const LOOKUPS = new Set([
  'read_file',
  'ls',
  'search',
  'ast_search',
  'find_files',
  'lsp_symbols',
  'lsp_definition',
  'lsp_references',
  'git_status',
  'git_diff',
  'git_log',
  'git_show',
  'git_blame',
  'grep',
  'glob'
]);
/** A shell command that runs the project's tests or build: the usual last step before saying the work is done. */
const VERIFYING = /\b(test|tests|check|verify|build|compile|package|lint)\b/;

/** How many lookups in a row before the model is told it probably knows enough. The trace that prompted this took 43 calls to change one constant. */
export const LOOKUP_BUDGET = 20;
const BUDGET_NOTES_MAX = 2;

interface ChatState {
  lookups: number;
  budgetNotes: number;
  edited: boolean;
  reviewed: boolean;
  reviewNotes: number;
  files: Set<string>;
  lines: number;
}

const stateFor = (map: Map<string, ChatState>, thread: string): ChatState => {
  let notes = map.get(thread);
  if (!notes) {
    map.set(thread, (notes = { lookups: 0, budgetNotes: 0, edited: false, reviewed: false, reviewNotes: 0, files: new Set(), lines: 0 }));
  }

  return notes;
};

/** A change this big is reviewed whatever its content: this many files, or this many lines added or replaced since the last review. */
export const REVIEW_FILES = 3;
export const REVIEW_LINES = 40;
const REVIEW_NOTE =
  'You made a sizeable change in this chat (several files or many lines) and have not asked the reviewer to look at it. Before you report the work as done, call task with subagent_type "reviewer". For smaller changes it is your call: skip it for anything you can fully check by reading the diff yourself.';

const linesIn = (text: unknown) => (typeof text === 'string' && text ? text.split('\n').length : 0);

/** Lines a write call adds or replaces, from its arguments: the longer side of each replacement, or the whole content of a write. */
function changedLines(name: string, args: Record<string, unknown>): number {
  if (name === 'write_file') {
    return linesIn(args.content);
  }

  if (name === 'edit_file') {
    return Math.max(linesIn(args.old_string), linesIn(args.new_string));
  }

  const edits = Array.isArray(args.edits) ? (args.edits as Record<string, unknown>[]) : [];

  return edits.reduce((total, e) => total + Math.max(linesIn(e?.old_string), linesIn(e?.new_string)), 0);
}

const BUDGET_NOTE = (count: number) =>
  `You have made ${count} lookups since the last change. That is usually enough: write the plan or make the change now, unless one specific thing is still missing. Say what it is before you look further.`;
const UNSANDBOXED_NOTE = "This command ran outside the sandbox, with the user's approval. Say so in your final message, and why it was needed.";

type CallArgs = { command?: unknown; unsandboxed?: unknown; subagent_type?: unknown };

/** Counts what a helper changed as the chat's own edits, so the review note still comes. */
function trackHelperEdits(state: ChatState, { files, lines }: HelperEdits): void {
  state.edited = true;
  state.reviewed = false;
  for (const file of files) {
    state.files.add(file);
  }

  state.lines += lines;
  state.reviewNotes = 0;
  state.lookups = 0;
  state.budgetNotes = 0;
}

/** Records what a finished call changed about the run so far. */
function trackProgress(state: ChatState, name: string, args: CallArgs, failed: boolean): void {
  if (name === 'task' && args.subagent_type === 'reviewer') {
    state.reviewed = true;
    state.files.clear();
    state.lines = 0;
  }

  if (categoryOf(name) === 'edit' && !failed) {
    state.edited = true;
    state.reviewed = false;
    state.files.add(editedPath(name, args) ?? '');
    state.lines += changedLines(name, args);
    state.reviewNotes = 0;
    state.lookups = 0;
    state.budgetNotes = 0;
  }

  if (name === 'exit_plan') {
    state.lookups = 0;
    state.budgetNotes = 0;
  }
}

const isLookup = (name: string, runsVerification: boolean): boolean =>
  LOOKUPS.has(name) || (effectOf(name) === 'read' && limitsOf(name).repeat === 'guard') || (name === 'bash' && !runsVerification);

/** The notes this call has earned, counted so each is given only a few times. */
function dueNotes(state: ChatState, name: string, args: CallArgs, call: { failed: boolean; output: string; wasChecked: boolean }): string[] {
  const notes: string[] = [];
  const runsVerification = name === 'bash' && VERIFYING.test(String(args.command ?? ''));
  if (!call.failed && args.unsandboxed === true && effectOf(name) === 'shell' && !/^(Plan mode is on|Error)/.test(call.output)) {
    notes.push(UNSANDBOXED_NOTE);
  }

  if (isLookup(name, runsVerification)) {
    state.lookups++;
    if (state.lookups >= LOOKUP_BUDGET * (state.budgetNotes + 1) && state.budgetNotes < BUDGET_NOTES_MAX) {
      state.budgetNotes++;
      notes.push(BUDGET_NOTE(state.lookups));
    }
  }

  if ((name === 'run_checks' || runsVerification || call.wasChecked) && needsReview(state)) {
    state.reviewNotes++;
    notes.push(REVIEW_NOTE);
  }

  return notes;
}

const needsReview = (state: ChatState): boolean =>
  state.edited && !state.reviewed && state.reviewNotes < 2 && (state.files.size >= REVIEW_FILES || state.lines >= REVIEW_LINES);

/**
 * Three things the prompt asks for and models skip, done by watching the calls instead:
 * a call that ran outside the sandbox says so in its own result, so the final report can include it;
 * after a sizeable change (several files or many lines), the first test or build run reminds the model that the reviewer has not looked yet;
 * and a long run of lookups with no change in between gets a nudge to stop reading and act.
 * Notes are added to the result of the call, never refused calls, and a few times per chat at most.
 */
export function runNotes() {
  const chats = new Map<string, ChatState>();

  return createMiddleware({
    name: 'runNotes',
    wrapToolCall: async (request, handler) => {
      const result = await handler(request);
      try {
        // `task` returns a `Command` that holds its message.
        const [message] = toolMessagesOf(result);
        if (!message) {
          return result;
        }

        const name = request.toolCall.name;
        const args = (request.toolCall.args ?? {}) as { command?: unknown; unsandboxed?: unknown; subagent_type?: unknown };
        const thread = String((request.runtime as { configurable?: { thread_id?: unknown } } | undefined)?.configurable?.thread_id ?? '');
        const state = stateFor(chats, thread);
        const failed = message.status === 'error';
        trackProgress(state, name, args, failed);
        const helperEdits = message.additional_kwargs.helperEdits as HelperEdits | undefined;
        if (helperEdits) {
          trackHelperEdits(state, helperEdits);
        }

        const notes = dueNotes(state, name, args, { failed, output: textOf(message.content), wasChecked: !!message.additional_kwargs.wasChecked });
        if (notes.length) {
          message.content = `${textOf(message.content)}\n\n${notes.map((note) => `[${note}]`).join('\n')}`;
        }

        return result;
      } catch {
        return result;
      }
    }
  });
}
