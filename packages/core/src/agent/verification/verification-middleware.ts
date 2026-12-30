import { relative, resolve, sep } from 'node:path';
import type { ToolMessage } from '@langchain/core/messages';
import { createMiddleware } from 'langchain';
import type { SnapshotStore } from '../../snapshots';
import { editedPath } from '@mempengy/shared/policy';
import { toolMessagesOf } from '../messages';
import { foldersOf, rootFor, writableFoldersOf } from '../roots';
import type { CheckReport } from '../../checks/run';
import {
  requestIdForMessages,
  revalidateVerification,
  verificationFor,
  type VerificationEvent,
  type VerificationCheckRow,
  type VerificationState
} from './verification';

export { requestIdForMessages as verificationRequestId } from './verification';

const META_KEY = 'verificationEvents';
const MAX_EVENTS = 80;
const MAX_PATHS = 40;
const MAX_ROWS = 80;
const MAX_TEXT = 180;

type RuntimeConfig = {
  configurable?: {
    workspace?: string;
    folders?: string[];
    checkpoint_ns?: string;
    thread_id?: unknown;
  };
};

type RequestMessage = { additional_kwargs?: Record<string, unknown> };

type CallRequest = {
  toolCall: { id?: string; name: string; args?: Record<string, unknown> };
  messages?: RequestMessage[];
  state?: { messages?: RequestMessage[] };
  runtime?: RuntimeConfig;
};

const historyOf = (request: CallRequest): RequestMessage[] => request.messages ?? request.state?.messages ?? [];

export type VerificationSnapshots = Pick<SnapshotStore, 'track' | 'diff'>;

/** Rebuilds evidence from checkpoint history and checks each certified root against the current disk identity. */
export async function verificationForCurrentFiles(messages: readonly unknown[], snapshots?: VerificationSnapshots): Promise<VerificationState> {
  const state = verificationFor(messages);
  const current = new Map<string, string | null>();
  for (const [root, rootState] of state.roots) {
    if (!rootState.checks.size && rootState.reviewedRevision === undefined) {
      continue;
    }

    try {
      current.set(root, (await snapshots?.track(root)) ?? null);
    } catch {
      current.set(root, null);
    }
  }

  return revalidateVerification(state, current);
}

type VerificationDetails =
  | { kind: 'changed'; root: string; paths: string[]; revision: string }
  | { kind: 'uncertain'; root?: string; reason?: string }
  | { kind: 'checked'; root: string; revision: string | null; scope: 'all' | 'subset'; unmatched: string[]; rows: VerificationCheckRow[] }
  | { kind: 'reviewed'; root: string; revision: string; passed: boolean };

interface ShellOutcomeRecord {
  exitCode: number | null;
  truncated: boolean;
  cancelled: boolean;
  executed: boolean;
  unsandboxed: boolean;
}

interface JobStateRecord {
  id: string;
  status: string;
  exitCode: number | null;
  startedAt: number;
  endedAt: number | null;
}

interface StoredJobEvidence {
  version: 1;
  kind: 'started' | 'observed';
  requestId: string;
  namespace: string;
  callId: string;
  jobId: string;
  root: string;
  startingRevision: string | null;
}

const short = (value: unknown): string | undefined => (typeof value === 'string' && value ? value.slice(0, MAX_TEXT) : undefined);

function appendEvents<Result>(result: Result, events: VerificationEvent[], callId?: string): Result {
  const bounded = events.slice(0, MAX_EVENTS);
  const messages = toolMessagesOf(result);
  const matched = callId ? messages.filter((message) => message.tool_call_id === callId) : [];
  for (const message of matched.length ? matched : messages) {
    const existing = (message.additional_kwargs?.[META_KEY] as VerificationEvent[] | undefined) ?? [];
    message.additional_kwargs = {
      ...message.additional_kwargs,
      [META_KEY]: [...existing, ...bounded].slice(-MAX_EVENTS)
    };
  }

  return result;
}

function eventForRoot(request: CallRequest, requestId: string, ordinal: number, event: VerificationDetails): VerificationEvent {
  return {
    version: 1,
    requestId,
    namespace: request.runtime?.configurable?.checkpoint_ns ?? 'lead',
    toolCallId: request.toolCall.id ?? 'unknown-call',
    ordinal,
    ...event
  } as VerificationEvent;
}

function relativeTarget(root: string, workspace: string, given: string, added: boolean): string {
  if (added) {
    return given.replace(/^[/\\]+/, '');
  }

  const absolute = resolve(workspace, given);
  if (absolute === workspace || absolute.startsWith(`${workspace}${sep}`)) {
    return relative(workspace, absolute);
  }

  return given.replace(/^[/\\]+/, '');
}

function rowsOf(value: unknown): VerificationCheckRow[] {
  if (!Array.isArray(value)) {
    return [];
  }

  return value.slice(0, MAX_ROWS).flatMap((candidate) => {
    if (!candidate || typeof candidate !== 'object') {
      return [];
    }

    const row = candidate as Partial<VerificationCheckRow>;
    if (typeof row.id !== 'string' || typeof row.name !== 'string' || !['passed', 'failed', 'skipped', 'incomplete'].includes(String(row.status))) {
      return [];
    }

    return [
      {
        id: row.id.slice(0, MAX_TEXT),
        name: row.name.slice(0, MAX_TEXT),
        status: row.status as VerificationCheckRow['status'],
        exitCode: typeof row.exitCode === 'number' ? row.exitCode : null,
        ...(short(row.location) ? { location: short(row.location) } : {}),
        ...(short(row.diagnosticCode) ? { diagnosticCode: short(row.diagnosticCode) } : {})
      }
    ];
  });
}

function reportOf(message: ToolMessage): CheckReport | undefined {
  const report = message.additional_kwargs?.checkReport ?? (message as ToolMessage & { artifact?: { checkReport?: unknown } }).artifact?.checkReport;
  if (!report || typeof report !== 'object') {
    return undefined;
  }

  const value = report as Partial<CheckReport>;
  if (typeof value.root !== 'string' || (value.scope !== 'all' && value.scope !== 'subset')) {
    return undefined;
  }

  return {
    root: value.root,
    scope: value.scope,
    unmatched: Array.isArray(value.unmatched) ? value.unmatched.filter((item): item is string => typeof item === 'string').slice(0, MAX_ROWS) : [],
    rows: rowsOf(value.rows)
  };
}

function artifactOf(message: ToolMessage): Record<string, unknown> {
  const artifact = (message as ToolMessage & { artifact?: unknown }).artifact;

  return artifact && typeof artifact === 'object' ? (artifact as Record<string, unknown>) : {};
}

function shellOutcomeOf(message: ToolMessage): ShellOutcomeRecord | undefined {
  const value = artifactOf(message).shellOutcome;
  if (!value || typeof value !== 'object') {
    return undefined;
  }

  const outcome = value as Partial<ShellOutcomeRecord>;
  if (typeof outcome.executed !== 'boolean' || typeof outcome.truncated !== 'boolean' || typeof outcome.cancelled !== 'boolean') {
    return undefined;
  }

  return {
    exitCode: typeof outcome.exitCode === 'number' ? outcome.exitCode : null,
    truncated: outcome.truncated,
    cancelled: outcome.cancelled,
    executed: outcome.executed,
    unsandboxed: outcome.unsandboxed === true
  };
}

function jobStateOf(value: unknown): JobStateRecord | undefined {
  if (!value || typeof value !== 'object') {
    return undefined;
  }

  const job = value as Partial<JobStateRecord>;
  if (typeof job.id !== 'string' || typeof job.status !== 'string' || typeof job.startedAt !== 'number') {
    return undefined;
  }

  return {
    id: job.id.slice(0, MAX_TEXT),
    status: job.status,
    exitCode: typeof job.exitCode === 'number' ? job.exitCode : null,
    startedAt: job.startedAt,
    endedAt: typeof job.endedAt === 'number' ? job.endedAt : null
  };
}

function jobStartOf(message: ToolMessage): JobStateRecord | undefined {
  return jobStateOf(artifactOf(message).jobStart);
}

function jobStatesOf(message: ToolMessage): JobStateRecord[] {
  const artifact = artifactOf(message);
  const single = jobStateOf(artifact.jobStatus);
  if (single) {
    return [single];
  }

  return Array.isArray(artifact.jobStatuses)
    ? artifact.jobStatuses
        .map(jobStateOf)
        .filter((job): job is JobStateRecord => !!job)
        .slice(0, MAX_ROWS)
    : [];
}

function evidenceOf(value: unknown): StoredJobEvidence | undefined {
  if (!value || typeof value !== 'object') {
    return undefined;
  }

  const evidence = value as Partial<StoredJobEvidence>;
  if (
    evidence.version !== 1 ||
    (evidence.kind !== 'started' && evidence.kind !== 'observed') ||
    typeof evidence.requestId !== 'string' ||
    typeof evidence.namespace !== 'string' ||
    typeof evidence.callId !== 'string' ||
    typeof evidence.jobId !== 'string' ||
    typeof evidence.root !== 'string'
  ) {
    return undefined;
  }

  return {
    version: 1,
    kind: evidence.kind,
    requestId: evidence.requestId,
    namespace: evidence.namespace,
    callId: evidence.callId,
    jobId: evidence.jobId,
    root: evidence.root,
    startingRevision: typeof evidence.startingRevision === 'string' ? evidence.startingRevision : null
  };
}

function evidencesOf(message: RequestMessage): StoredJobEvidence[] {
  const value = message.additional_kwargs?.jobEvidence;

  return (Array.isArray(value) ? value : value ? [value] : []).map(evidenceOf).filter((entry): entry is StoredJobEvidence => !!entry);
}

function attachJobEvidence(result: unknown, callId: string | undefined, evidence: Record<string, unknown>): void {
  const messages = toolMessagesOf(result);
  const matched = callId ? messages.filter((message) => message.tool_call_id === callId) : [];
  for (const message of matched.length ? matched : messages) {
    const existing = message.additional_kwargs?.jobEvidence;
    const previous = (Array.isArray(existing) ? existing : existing ? [existing] : []).filter((entry) => evidenceOf(entry));
    message.additional_kwargs = { ...message.additional_kwargs, jobEvidence: [...previous, evidence].slice(-MAX_ROWS) };
  }
}

/** Records only successful file mutations and revision-bound structured check outcomes. */
export function verificationMiddleware(snapshots?: VerificationSnapshots) {
  return createMiddleware({
    name: 'verification',
    wrapToolCall: async (rawRequest, handler) => {
      const request = rawRequest as CallRequest;
      const config = request.runtime?.configurable;
      const history = historyOf(request);
      const requestId = requestIdForMessages(history);
      if (!config?.workspace || !requestId) {
        return handler(rawRequest);
      }

      // A completed reviewer earns credit only for already passing, current evidence.
      if (request.toolCall.name === 'task' && request.toolCall.args?.subagent_type === 'reviewer') {
        const prior = await verificationForCurrentFiles(history, snapshots);
        const result = await handler(rawRequest);
        const messages = toolMessagesOf(result);
        if (messages.some((message) => message.status !== 'error')) {
          const events: VerificationEvent[] = [];
          for (const root of prior.roots.values()) {
            const currentPass =
              root.checks.size > 0 &&
              root.checkScope === 'all' &&
              !root.unmatched.length &&
              !root.uncertain &&
              [...root.checks.values()].every((row) => row.status === 'passed') &&
              root.checkRevision === root.revision &&
              root.revision;
            if (!currentPass) {
              continue;
            }

            let revision: string | null = null;
            try {
              revision = (await snapshots?.track(root.root)) ?? null;
            } catch {
              revision = null;
            }

            if (revision === root.revision) {
              events.push(eventForRoot(request, requestId, events.length, { kind: 'reviewed', root: root.root, revision, passed: true }));
            }
          }

          if (events.length) {
            appendEvents(result, events, request.toolCall.id);
          }
        }

        return result;
      }

      if (request.toolCall.name === 'bash') {
        const roots = [...new Set([config.workspace, ...writableFoldersOf({ configurable: config })])];
        const before = new Map<string, string | null>();
        for (const root of roots) {
          try {
            before.set(root, (await snapshots?.track(root)) ?? null);
          } catch {
            before.set(root, null);
          }
        }

        const result = await handler(rawRequest);
        const messages = toolMessagesOf(result);
        const selected = request.toolCall.id ? messages.filter((message) => message.tool_call_id === request.toolCall.id) : messages;
        const outcome = selected.map(shellOutcomeOf).find((candidate) => candidate?.executed);
        if (!outcome) {
          return result;
        }

        const events: VerificationEvent[] = [];
        if (outcome.unsandboxed) {
          events.push(eventForRoot(request, requestId, 0, { kind: 'uncertain', reason: 'unsandboxed shell may have changed files outside observed roots' }));
        } else {
          for (const root of roots) {
            const start = before.get(root) ?? null;
            let end: string | null = null;
            try {
              end = (await snapshots?.track(root)) ?? null;
            } catch {
              end = null;
            }

            if (start === null || end === null) {
              events.push(eventForRoot(request, requestId, events.length, { kind: 'uncertain', root, reason: 'snapshot unavailable around shell command' }));
              continue;
            }

            if (start === end) {
              continue;
            }

            try {
              const diff = await snapshots!.diff(root, start, end);
              const paths = diff.files.map((file) => file.path).slice(0, MAX_PATHS);
              if (diff.truncated || diff.files.length > MAX_PATHS) {
                events.push(
                  eventForRoot(request, requestId, events.length, { kind: 'uncertain', root, reason: 'shell changed more files than evidence can list' })
                );
              } else if (paths.length) {
                events.push(eventForRoot(request, requestId, events.length, { kind: 'changed', root, paths, revision: end }));
              }
            } catch {
              events.push(
                eventForRoot(request, requestId, events.length, { kind: 'uncertain', root, reason: 'snapshot diff unavailable after shell command' })
              );
            }
          }
        }

        return events.length ? appendEvents(result, events, request.toolCall.id) : result;
      }

      if (request.toolCall.name === 'bash_start') {
        let startingRevision: string | null = null;
        try {
          startingRevision = (await snapshots?.track(config.workspace)) ?? null;
        } catch {
          startingRevision = null;
        }

        const result = await handler(rawRequest);
        const messages = toolMessagesOf(result);
        const selected = request.toolCall.id ? messages.filter((message) => message.tool_call_id === request.toolCall.id) : messages;
        const job = selected.map(jobStartOf).find((candidate) => !!candidate);
        if (job) {
          attachJobEvidence(result, request.toolCall.id, {
            version: 1,
            kind: 'started',
            requestId,
            namespace: request.runtime?.configurable?.checkpoint_ns ?? 'lead',
            callId: request.toolCall.id ?? 'unknown-call',
            jobId: job.id,
            root: config.workspace,
            startingRevision
          });
        }

        return result;
      }

      if (['bash_status', 'bash_output', 'bash_kill'].includes(request.toolCall.name)) {
        const result = await handler(rawRequest);
        const messages = toolMessagesOf(result);
        const selected = request.toolCall.id ? messages.filter((message) => message.tool_call_id === request.toolCall.id) : messages;
        const statuses = selected.flatMap(jobStatesOf);
        const starts = history.flatMap(evidencesOf).filter((entry) => entry.kind === 'started');
        const events: VerificationEvent[] = [];
        if (!statuses.length && typeof request.toolCall.args?.job_id === 'string') {
          const start = starts.find((entry) => entry.jobId === request.toolCall.args?.job_id);
          if (start) {
            events.push(
              eventForRoot(request, requestId, events.length, { kind: 'uncertain', root: start.root, reason: 'background job status is unavailable' })
            );
            attachJobEvidence(result, request.toolCall.id, {
              ...start,
              kind: 'observed',
              observedRequestId: requestId,
              callId: request.toolCall.id ?? 'unknown-call',
              status: 'lost',
              exitCode: null,
              terminal: true,
              tracked: true
            });
          }
        }

        for (const job of statuses) {
          const start = starts.find((entry) => entry.jobId === job.id);
          if (!start) {
            attachJobEvidence(result, request.toolCall.id, {
              version: 1,
              kind: 'observed',
              requestId,
              namespace: request.runtime?.configurable?.checkpoint_ns ?? 'lead',
              callId: request.toolCall.id ?? 'unknown-call',
              jobId: job.id,
              root: config.workspace,
              startingRevision: null,
              status: job.status,
              exitCode: job.exitCode,
              terminal: job.status !== 'running',
              tracked: false
            });
            continue;
          }

          const terminal = job.status !== 'running';
          let currentRevision: string | null = null;
          if (terminal) {
            try {
              currentRevision = (await snapshots?.track(start.root)) ?? null;
            } catch {
              currentRevision = null;
            }

            if (!start.startingRevision || !currentRevision) {
              events.push(
                eventForRoot(request, requestId, events.length, { kind: 'uncertain', root: start.root, reason: 'snapshot unavailable around background job' })
              );
            } else if (start.startingRevision !== currentRevision) {
              try {
                const diff = await snapshots!.diff(start.root, start.startingRevision, currentRevision);
                const paths = diff.files.map((file) => file.path).slice(0, MAX_PATHS);
                if (diff.truncated || diff.files.length > MAX_PATHS) {
                  events.push(
                    eventForRoot(request, requestId, events.length, {
                      kind: 'uncertain',
                      root: start.root,
                      reason: 'background job changed more files than evidence can list'
                    })
                  );
                } else if (paths.length) {
                  events.push(eventForRoot(request, requestId, events.length, { kind: 'changed', root: start.root, paths, revision: currentRevision }));
                }
              } catch {
                events.push(
                  eventForRoot(request, requestId, events.length, {
                    kind: 'uncertain',
                    root: start.root,
                    reason: 'snapshot diff unavailable after background job'
                  })
                );
              }
            }
          }

          attachJobEvidence(result, request.toolCall.id, {
            ...start,
            kind: 'observed',
            observedRequestId: requestId,
            callId: request.toolCall.id ?? 'unknown-call',
            status: job.status,
            exitCode: job.exitCode,
            endedAt: job.endedAt,
            terminal,
            currentRevision
          });
        }

        return events.length ? appendEvents(result, events, request.toolCall.id) : result;
      }

      const given = editedPath(request.toolCall.name, request.toolCall.args);
      if (given) {
        const at = rootFor(config.workspace, foldersOf({ configurable: config }), given);
        let before: string | null = null;
        try {
          before = (await snapshots?.track(at.root)) ?? null;
        } catch {
          before = null;
        }

        const result = await handler(rawRequest);
        const messages = toolMessagesOf(result);
        if (!messages.some((message) => message.status !== 'error')) {
          return result;
        }

        let after: string | null = null;
        try {
          after = (await snapshots?.track(at.root)) ?? null;
        } catch {
          after = null;
        }

        if (!before || !after) {
          return appendEvents(
            result,
            [eventForRoot(request, requestId, 0, { kind: 'uncertain', root: at.root, reason: 'snapshot unavailable around file change' })],
            request.toolCall.id
          );
        }

        if (before === after) {
          return appendEvents(
            result,
            [eventForRoot(request, requestId, 0, { kind: 'uncertain', root: at.root, reason: 'snapshot did not show the successful write' })],
            request.toolCall.id
          );
        }

        try {
          const diff = await snapshots!.diff(at.root, before, after);
          const path = relativeTarget(at.root, config.workspace, at.path, at.added);
          const paths = diff.files.map((file) => file.path).slice(0, MAX_PATHS);
          const pathMatches = paths.includes(path) || paths.includes(path.replace(/\\/g, '/'));
          if (diff.truncated || !pathMatches || paths.some((candidate) => candidate !== path && candidate !== path.replace(/\\/g, '/'))) {
            return appendEvents(
              result,
              [eventForRoot(request, requestId, 0, { kind: 'uncertain', root: at.root, reason: 'snapshot diff includes an unclassified change' })],
              request.toolCall.id
            );
          }

          return appendEvents(
            result,
            [eventForRoot(request, requestId, 0, { kind: 'changed', root: at.root, paths: [path], revision: after })],
            request.toolCall.id
          );
        } catch {
          return appendEvents(
            result,
            [eventForRoot(request, requestId, 0, { kind: 'uncertain', root: at.root, reason: 'snapshot diff unavailable after file change' })],
            request.toolCall.id
          );
        }
      }

      if (request.toolCall.name !== 'run_checks') {
        return handler(rawRequest);
      }

      const target = typeof request.toolCall.args?.folder === 'string' ? request.toolCall.args.folder : config.workspace;
      const targetRoot = rootFor(config.workspace, foldersOf({ configurable: config }), target).root;
      let before: string | null = null;
      try {
        before = (await snapshots?.track(targetRoot)) ?? null;
      } catch {
        before = null;
      }

      const result = await handler(rawRequest);
      const messages = toolMessagesOf(result);
      const events: VerificationEvent[] = [];
      for (const message of messages) {
        const report = reportOf(message);
        if (!report) {
          continue;
        }

        const root = rootFor(config.workspace, foldersOf({ configurable: config }), report.root || targetRoot).root;
        let after: string | null = null;
        try {
          after = (await snapshots?.track(root)) ?? null;
        } catch {
          after = null;
        }

        const stable = root === targetRoot && before !== null && after !== null && before === after;
        const ordinal = events.length;
        events.push(
          eventForRoot(request, requestId, ordinal, {
            kind: 'checked',
            root,
            revision: stable ? before : null,
            scope: report.scope,
            unmatched: report.unmatched,
            rows: report.rows
          })
        );
        if (!stable) {
          events.push(
            eventForRoot(request, requestId, events.length, {
              kind: 'uncertain',
              root,
              reason: before === null || after === null ? 'snapshot unavailable around check' : 'workspace changed while checks ran'
            })
          );
        }
      }

      return events.length ? appendEvents(result, events, request.toolCall.id) : result;
    }
  });
}
