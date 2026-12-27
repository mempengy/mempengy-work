// Orchestrator's hold on the helpers that edit: one at a time in a chat, and the project's checks run on what the builder changed.
import { ToolMessage } from '@langchain/core/messages';
import { getConfig, getWriter, isGraphInterrupt } from '@langchain/langgraph';
import { createMiddleware, type ToolCallHandler, type ToolCallRequest } from 'langchain';
import { randomUUID } from 'node:crypto';
import { formatChecks, runChecks, type CheckReport } from '../checks/run';
import { localContext } from '../workspace';
import type { ChecksResult } from '@mempengy/shared/events';
import type { AgentBlueprint } from './agent-factory';
import { mayRunChecks } from './helpers';
import { toolMessagesOf } from './messages';
import { writableFoldersOf } from './roots';
import { BUILDER } from './subagents';
import {
  appendBuilderReport,
  appendVerificationEvents,
  changesSince,
  delegatedEvents,
  requestContext,
  takeBaseline,
  uncertainForChanges,
  type Baseline,
  type FolderSnapshots,
  type HelperEdits
} from './delegation-evidence';

export type { FolderSnapshots, HelperEdits };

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

interface GeneralPurposeInput {
  request: ToolCallRequest;
  handler: ToolCallHandler;
  blueprint: AgentBlueprint;
  snapshots: FolderSnapshots | undefined;
  callId: string;
  baselineChanged: (baseline: Baseline) => void;
}

async function handleGeneralPurpose({ request, handler, blueprint, snapshots, callId, baselineChanged }: GeneralPurposeInput) {
  const context = requestContext(request);
  const folders = [blueprint.workspace, ...writableFoldersOf({ configurable: getConfig().configurable })];
  const baseline = await takeBaseline(snapshots, folders);
  baselineChanged(baseline);
  const result = await handler(request);
  const { changed, edits } = await changesSince(snapshots, folders, baseline);
  if (changed.length) {
    appendVerificationEvents(result, uncertainForChanges(changed, { ...context, callId }, 'editing helper changed files without a structured check report'));
    for (const message of toolMessagesOf(result)) {
      message.additional_kwargs = { ...message.additional_kwargs, helperEdits: edits, wasChecked: false };
    }
  }

  return result;
}

interface BuilderInput {
  request: ToolCallRequest;
  handler: ToolCallHandler;
  blueprint: AgentBlueprint;
  state: DelegationState;
  snapshots: FolderSnapshots | undefined;
  threadId: string;
  callId: string;
  key: string;
}

async function handleBuilder({ request, handler, blueprint, state, snapshots, threadId, callId, key }: BuilderInput) {
  const result = await handler(request);
  const context = requestContext(request);
  await reportChecks(result, blueprint, {
    threadId,
    callId,
    requestId: context.requestId,
    namespace: context.namespace,
    baseline: state.baselines.get(key),
    snapshots
  });

  return result;
}

interface FailedEditorInput {
  error: unknown;
  request: ToolCallRequest;
  blueprint: AgentBlueprint;
  helperBaseline: Baseline | undefined;
  snapshots: FolderSnapshots | undefined;
  callId: string;
}

async function failedEditorResult({ error, request, blueprint, helperBaseline, snapshots, callId }: FailedEditorInput): Promise<ToolMessage> {
  const context = requestContext(request);
  const folders = [blueprint.workspace, ...writableFoldersOf({ configurable: getConfig().configurable })];
  const changes = await changesSince(snapshots, folders, helperBaseline).catch(() => ({
    changed: folders,
    edits: { files: [...folders], lines: 0 },
    revisions: new Map()
  }));
  const failure = new ToolMessage({
    content: `The builder could not finish: ${String((error as Error)?.message ?? error)}`,
    tool_call_id: callId,
    name: 'task',
    status: 'error'
  });
  failure.additional_kwargs = { helperEdits: changes.edits, wasChecked: false };
  appendVerificationEvents(failure, uncertainForChanges(changes.changed, { ...context, callId }, 'builder failed before it could report reliable check state'));
  getWriter()?.({ subChecks: { task: callId, checks: { state: 'skipped', summary: 'builder failed before checks could run' } } });

  return failure;
}

interface Outcome extends ChecksResult {
  /** What goes to the model, under the builder's report. */
  report: string;
  reports: CheckReport[];
}

const skipped = (reason: string): Outcome => ({ state: 'skipped', summary: reason, report: `Checks: not run, because ${reason}.`, reports: [] });

interface RanCheck {
  cwd: string;
  failed: number;
  head: string;
  details: string[];
  report: CheckReport;
}

function checkSummary(changed: string[], ran: RanCheck[], missing: string[]): { summary: string; report: string } {
  const heads = [
    ...ran.map((run) => (changed.length > 1 ? `${run.cwd}: ${run.head}` : run.head)),
    ...missing.map((root) => `${root}: checks skipped (no recognized checks)`)
  ];

  return {
    summary: heads.join('\n'),
    report: `Checks run by the app after the builder finished. ${ran
      .map((run) => formatChecks({ head: changed.length > 1 ? `${run.cwd}: ${run.head}` : run.head, details: run.details }))
      .concat(missing.map((root) => `${root}: checks skipped (no recognized checks)`))
      .join('\n\n')}`
  };
}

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
    const reports = await Promise.all(
      changed.map(async (root) => {
        const { source, checks } = await (blueprint.context ?? localContext).checks(root);

        return {
          root,
          scope: 'all' as const,
          unmatched: [],
          rows: checks.map((check, index) => ({ id: `${root}#${source}:${index}`, name: check.name, status: 'skipped' as const, exitCode: null }))
        };
      })
    );
    const reason = refusal ?? 'commands cannot run here';
    const folders = changed.map((root) => `${root}: checks skipped (${reason})`);

    return {
      ...skipped(reason),
      summary: folders.length ? folders.join('\n') : reason,
      report: folders.length ? `Checks not run. ${folders.join('\n')}` : `Checks: not run, because ${reason}.`,
      reports
    };
  }

  const { signal, configurable } = getConfig();
  const folders = writableFoldersOf({ configurable });
  const ran: RanCheck[] = [];
  const reports: CheckReport[] = [];
  const missing: string[] = [];
  for (const cwd of changed) {
    const { source, checks } = await (blueprint.context ?? localContext).checks(cwd);
    if (checks.length) {
      const result = await runChecks(deps, checks, {
        cwd,
        folders,
        skipsTests: true,
        threadId,
        signal,
        source,
        ids: checks.map((_, index) => `${source}:${index}`),
        scope: 'all'
      });
      ran.push({ cwd, ...result });
      reports.push({ ...result.report, root: cwd });
    } else {
      missing.push(cwd);
      reports.push({ root: cwd, scope: 'all', unmatched: [], rows: [] });
    }
  }

  if (!ran.length) {
    return { ...skipped('the project has no checks that are known'), reports };
  }

  const hasFailure = ran.some((run) => run.failed > 0);
  const hasSkippedRoot = missing.length > 0;
  let state: ChecksResult['state'] = 'passed';
  if (hasFailure) {
    state = 'failed';
  } else if (hasSkippedRoot) {
    state = 'skipped';
  }

  const rendered = checkSummary(changed, ran, missing);

  return {
    state,
    ...rendered,
    reports
  };
}

/** Adds the checks to the builder's report and tells the window how they went. */
async function reportChecks(
  result: unknown,
  blueprint: AgentBlueprint,
  call: { threadId: string; callId: string; requestId?: string; namespace: string; baseline: Baseline | undefined; snapshots?: FolderSnapshots }
) {
  const { configurable } = getConfig();
  const folders = [blueprint.workspace, ...writableFoldersOf({ configurable })];
  const { changed, edits, revisions } = await changesSince(call.snapshots, folders, call.baseline);
  const { report, state, summary, reports } = await checkChanges(blueprint, changed, call.threadId);
  getWriter()?.({ subChecks: { task: call.callId, checks: { state, summary } } });

  const context = { callId: call.callId, requestId: call.requestId, namespace: call.namespace };
  const verificationEvents = await delegatedEvents({ changed, revisions, reports, snapshots: call.snapshots, context });
  appendBuilderReport({ result, report, edits, wasChecked: state !== 'skipped', reports });
  if (verificationEvents.length) {
    appendVerificationEvents(result, verificationEvents);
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
      let helperBaseline: Baseline | undefined;
      try {
        if (helper !== BUILDER.name) {
          return await handleGeneralPurpose({
            request,
            handler,
            blueprint,
            snapshots,
            callId,
            baselineChanged: (baseline) => {
              helperBaseline = baseline;
            }
          });
        }

        if (state.unstarted.delete(key)) {
          const folders = [blueprint.workspace, ...writableFoldersOf({ configurable: getConfig().configurable })];
          state.baselines.set(key, await takeBaseline(snapshots, folders));
        }

        helperBaseline = state.baselines.get(key);

        return await handleBuilder({ request, handler, blueprint, state, snapshots, threadId, callId, key });
      } catch (e) {
        isWaiting = isGraphInterrupt(e);
        if (EDITORS.has(helper) && !isWaiting) {
          return await failedEditorResult({ error: e, request, blueprint, helperBaseline, snapshots, callId });
        }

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
