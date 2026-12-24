// Orchestrator's hold on the helpers that edit: one at a time in a chat, and the project's checks run on what the builder changed.
import { ToolMessage } from '@langchain/core/messages';
import { getConfig, getWriter, isGraphInterrupt } from '@langchain/langgraph';
import { createMiddleware } from 'langchain';
import { randomUUID } from 'node:crypto';
import { detectChecks } from '../checks/detect';
import { formatChecks, runChecks } from '../checks/run';
import type { ChecksResult } from '../../shared/events';
import type { SnapshotStore } from '../snapshots';
import type { AgentBlueprint } from './agent-factory';
import { mayRunChecks } from './helpers';
import { toolMessagesOf } from './messages';
import { writableFoldersOf } from './roots';
import { BUILDER } from './subagents';

export type FolderSnapshots = Pick<SnapshotStore, 'track' | 'diff'>;

/** What a delegated edit changed: the files, where they could be told apart, and the lines added to them. */
export interface HelperEdits {
  files: string[];
  lines: number;
}

/** Each folder as it was before the builder started; null where it has no snapshot. */
type Baseline = Map<string, string | null>;

export class DelegationState {
  /** The call of the editing helper at work, by chat. */
  readonly editors = new Map<string, string>();
  /** The calls the model has just made, which have not started yet. A call that is not here is one that resumes after a restart. */
  readonly unstarted = new Set<string>();
  /** By call, kept while the call waits for the user's answer: it then runs again from its start, after the first edits. */
  readonly baselines = new Map<string, Baseline>();
}

const EDITORS = new Set([BUILDER.name, 'general-purpose']);
const BUSY =
  'Not started: another helper that edits files is still working in this chat, and only one may at a time. Wait for its report, then delegate again.';

const delegatesTo = (call: { name: string; args?: Record<string, unknown> }) => (call.name === 'task' ? String(call.args?.subagent_type ?? '') : '');
const keyOf = (threadId: string, callId: string) => `${threadId}:${callId}`;

async function takeBaseline(snapshots: FolderSnapshots | undefined, folders: string[]): Promise<Baseline> {
  return new Map(await Promise.all(folders.map(async (folder) => [folder, (await snapshots?.track(folder)) ?? null] as const)));
}

/** What changed in the folders since the baseline. A folder that cannot be compared counts as changed. */
async function changesSince(snapshots: FolderSnapshots | undefined, folders: string[], baseline: Baseline | undefined) {
  const changed: string[] = [];
  const edits: HelperEdits = { files: [], lines: 0 };
  for (const folder of folders) {
    const before = baseline?.get(folder);
    const after = before ? await snapshots?.track(folder) : null;
    if (before && after && before === after) {
      continue;
    }

    changed.push(folder);
    if (before && after) {
      // The list only feeds the review note: failing to read it must not fail the run.
      const diff = await snapshots!.diff(folder, before, after).catch(() => null);
      edits.files.push(...(diff?.files.map((file) => `${folder}/${file.path}`) ?? [folder]));
      edits.lines += diff?.additions ?? 0;
    } else {
      edits.files.push(folder);
    }
  }

  return { changed, edits };
}

interface Outcome extends ChecksResult {
  /** What goes to the model, under the builder's report. */
  report: string;
}

const skipped = (reason: string): Outcome => ({ state: 'skipped', summary: reason, report: `Checks: not run, because ${reason}.` });

/** Why the checks may not run now, or undefined when they may. */
function refusalFor(blueprint: AgentBlueprint, threadId: string): string | undefined {
  if (blueprint.isPlanning?.(threadId)) {
    return 'the chat is in plan mode';
  }

  return mayRunChecks(blueprint, threadId) ? undefined : 'this chat asks before it runs commands';
}

async function checkChanges(blueprint: AgentBlueprint, changed: string[], threadId: string): Promise<Outcome> {
  const refusal = refusalFor(blueprint, threadId);
  const deps = blueprint.diagnostics;
  if (!changed.length) {
    return skipped('the builder changed no files');
  }

  if (refusal || !deps) {
    return skipped(refusal ?? 'commands cannot run here');
  }

  const { signal, configurable } = getConfig();
  const folders = writableFoldersOf({ configurable });
  const ran = [];
  for (const cwd of changed) {
    const checks = detectChecks(cwd);
    if (checks.length) {
      ran.push({ cwd, ...(await runChecks(deps, checks, { cwd, folders, skipsTests: true, threadId, signal })) });
    }
  }

  if (!ran.length) {
    return skipped('the project has no checks that are known');
  }

  const isPassing = ran.every((run) => !run.failed);
  // With one folder, naming it would say nothing.
  const heads = ran.map((run) => (ran.length > 1 ? `${run.cwd}: ${run.head}` : run.head));

  return {
    state: isPassing ? 'passed' : 'failed',
    summary: heads.join('\n'),
    report: `Checks run by the app after the builder finished. ${ran.map((run, i) => formatChecks({ head: heads[i], details: run.details })).join('\n\n')}`
  };
}

/** Adds the checks to the builder's report and tells the window how they went. */
async function reportChecks(
  result: unknown,
  blueprint: AgentBlueprint,
  call: { threadId: string; callId: string; baseline: Baseline | undefined; snapshots?: FolderSnapshots }
) {
  const { configurable } = getConfig();
  const folders = [blueprint.workspace, ...writableFoldersOf({ configurable })];
  const { changed, edits } = await changesSince(call.snapshots, folders, call.baseline);
  const { report, state, summary } = await checkChanges(blueprint, changed, call.threadId);
  getWriter()?.({ subChecks: { task: call.callId, checks: { state, summary } } });
  for (const message of toolMessagesOf(result)) {
    message.content = typeof message.content === 'string' ? `${message.content}\n\n${report}` : [...message.content, { type: 'text' as const, text: report }];
    if (changed.length) {
      message.additional_kwargs = { ...message.additional_kwargs, helperEdits: edits, wasChecked: state !== 'skipped' };
    }
  }
}

/** Sits on the lead only, around its `task` calls. */
export function delegationGate(blueprint: AgentBlueprint, { state, snapshots }: { state: DelegationState; snapshots?: FolderSnapshots }) {
  return createMiddleware({
    name: 'delegationGate',
    afterModel: (messagesState, runtime) => {
      const threadId = String((runtime as { configurable?: { thread_id?: unknown } }).configurable?.thread_id ?? '');
      const calls = (messagesState.messages.at(-1) as { tool_calls?: { id?: string; name: string; args?: Record<string, unknown> }[] })?.tool_calls ?? [];
      for (const call of calls) {
        if (delegatesTo(call) === BUILDER.name && call.id) {
          state.unstarted.add(keyOf(threadId, call.id));
        }
      }
    },
    wrapToolCall: async (request, handler) => {
      const helper = delegatesTo(request.toolCall);
      if (!EDITORS.has(helper)) {
        return handler(request);
      }

      const threadId = String((request.runtime as { configurable?: { thread_id?: unknown } }).configurable?.thread_id ?? '');
      const callId = request.toolCall.id ?? randomUUID();
      const editing = state.editors.get(threadId);
      if (editing && editing !== callId) {
        return new ToolMessage({ content: BUSY, tool_call_id: callId, name: 'task', status: 'error' });
      }

      // Taken before the first await: the calls of one turn start together.
      state.editors.set(threadId, callId);
      const key = keyOf(threadId, callId);
      let isWaiting = false;
      try {
        if (helper !== BUILDER.name) {
          return await handler(request);
        }

        if (state.unstarted.delete(key)) {
          const folders = [blueprint.workspace, ...writableFoldersOf({ configurable: getConfig().configurable })];
          state.baselines.set(key, await takeBaseline(snapshots, folders));
        }

        const result = await handler(request);
        await reportChecks(result, blueprint, { threadId, callId, baseline: state.baselines.get(key), snapshots });

        return result;
      } catch (e) {
        isWaiting = isGraphInterrupt(e);
        throw e;
      } finally {
        state.editors.delete(threadId);
        if (!isWaiting) {
          state.baselines.delete(key);
        }
      }
    }
  });
}
