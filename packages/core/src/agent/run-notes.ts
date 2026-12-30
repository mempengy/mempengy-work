import { createMiddleware } from 'langchain';
import { limitsOf } from '@mempengy/shared/limits';
import { categoryOf, editedPath, effectOf } from '@mempengy/shared/policy';
import type { HelperEdits } from './delegation-gate';
import { textOf, toolMessagesOf } from './messages';
import { verificationFor, verificationNote, type VerificationState } from './verification/verification';

/** Tools that look at things without changing them. A feature's own lookups count by their effect and limits below. */
const LOOKUPS = new Set(['read_file', 'ls', 'search', 'ast_search', 'code_outline', 'find_files', 'grep', 'glob']);

/** How many lookups in a row before the model is told it probably knows enough. The trace that prompted this took 43 calls to change one constant. */
export const LOOKUP_BUDGET = 20;
const BUDGET_NOTES_MAX = 2;

interface ChatState {
  lookups: number;
  budgetNotes: number;
  edited: boolean;
  reviewed: boolean;
  reviewAttempted: boolean;
  reviewNotes: number;
  files: Set<string>;
  lines: number;
  verificationNoteKey?: string;
  repairWarningKey?: string;
}

const stateFor = (map: Map<string, ChatState>, thread: string): ChatState => {
  let notes = map.get(thread);
  if (!notes) {
    map.set(
      thread,
      (notes = { lookups: 0, budgetNotes: 0, edited: false, reviewed: false, reviewAttempted: false, reviewNotes: 0, files: new Set(), lines: 0 })
    );
  }

  return notes;
};

/** A change this big is reviewed whatever its content: this many files, or this many lines added or replaced since the last review. */
export const REVIEW_FILES = 3;
export const REVIEW_LINES = 40;
const REVIEW_NOTE = 'Relevant checks pass for this sizeable change. Before reporting it done, ask task with subagent_type "reviewer" to inspect it once.';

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
  state.reviewAttempted = false;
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
  if (categoryOf(name) === 'edit' && !failed) {
    state.edited = true;
    state.reviewed = false;
    state.reviewAttempted = false;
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

const isLookup = (name: string): boolean => LOOKUPS.has(name) || (effectOf(name) === 'read' && limitsOf(name).repeat === 'guard');

/** The notes this call has earned, counted so each is given only a few times. */
function dueNotes(
  state: ChatState,
  name: string,
  args: CallArgs,
  call: { failed: boolean; output: string },
  evidence: VerificationState,
  relevant: boolean
): string[] {
  const notes: string[] = [];
  if ([...evidence.roots.values()].some((root) => root.reviewedRevision && root.reviewedRevision === root.revision)) {
    state.reviewed = true;
    state.files.clear();
    state.lines = 0;
  }

  if (!call.failed && args.unsandboxed === true && effectOf(name) === 'shell' && !/^(Plan mode is on|Error)/.test(call.output)) {
    notes.push(UNSANDBOXED_NOTE);
  }

  if (isLookup(name)) {
    state.lookups++;
    if (state.lookups >= LOOKUP_BUDGET * (state.budgetNotes + 1) && state.budgetNotes < BUDGET_NOTES_MAX) {
      state.budgetNotes++;
      notes.push(BUDGET_NOTE(state.lookups));
    }
  }

  if (relevant && allCurrentChecksPass(evidence) && needsReview(state)) {
    state.reviewNotes++;
    notes.push(REVIEW_NOTE);
  }

  const note = verificationNote(evidence);
  if (relevant && note && !call.failed && state.verificationNoteKey !== `${evidence.requestId ?? ''}\0${note}`) {
    state.verificationNoteKey = `${evidence.requestId ?? ''}\0${note}`;
    notes.push(note);
  }

  const repairWarning = evidence.repeatedRepairWarning;
  const repairWarningKey = repairWarning ? `${evidence.requestId ?? ''}\0${repairWarning}` : undefined;
  if (relevant && repairWarning && repairWarningKey !== state.repairWarningKey) {
    state.repairWarningKey = repairWarningKey;
    notes.push(repairWarning);
  }

  return notes;
}

function allCurrentChecksPass(state: VerificationState): boolean {
  const roots = [...state.roots.values()];

  return (
    roots.length > 0 &&
    roots.every(
      (root) =>
        root.checks.size > 0 &&
        root.checkScope === 'all' &&
        !root.unmatched.length &&
        !root.uncertain &&
        root.checkRevision === root.revision &&
        [...root.checks.values()].every((row) => row.status === 'passed')
    )
  );
}

const needsReview = (state: ChatState): boolean =>
  state.edited && !state.reviewed && !state.reviewAttempted && state.reviewNotes < 2 && (state.files.size >= REVIEW_FILES || state.lines >= REVIEW_LINES);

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

        if (name === 'task' && args.subagent_type === 'reviewer' && !failed) {
          // A reviewer may have requested a fix. Fresh checks are still required, but do not recursively ask again.
          state.reviewAttempted = true;
        }

        const source = request as typeof request & { messages?: unknown[]; state?: { messages?: unknown[] } };
        const history = source.messages ?? source.state?.messages ?? [];
        const hasVerificationEvent = Array.isArray(message.additional_kwargs?.verificationEvents) && message.additional_kwargs.verificationEvents.length > 0;
        const evidence = hasVerificationEvent ? verificationFor([...history, ...toolMessagesOf(result)]) : verificationFor(history);
        const notes = dueNotes(state, name, args, { failed, output: textOf(message.content) }, evidence, hasVerificationEvent);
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
