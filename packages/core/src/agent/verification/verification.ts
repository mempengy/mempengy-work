import { createHash } from 'node:crypto';
import { AIMessage, ToolMessage } from '@langchain/core/messages';
import { isCompactionNote } from '../internal-messages';
import { messageKind } from '../messages';

/** A check outcome safe to retain as bounded verification metadata. */
export interface VerificationCheckRow {
  id: string;
  name: string;
  status: 'passed' | 'failed' | 'skipped' | 'incomplete';
  exitCode: number | null;
  location?: string;
  diagnosticCode?: string;
}

export interface VerificationBaseEvent {
  version: 1;
  requestId: string;
  namespace: string;
  toolCallId: string;
  ordinal: number;
  kind: 'changed' | 'uncertain' | 'checked' | 'reviewed';
}

export type VerificationEvent =
  | (VerificationBaseEvent & { kind: 'changed'; root: string; paths: string[]; revision: string })
  | (VerificationBaseEvent & { kind: 'uncertain'; root?: string; reason?: string })
  | (VerificationBaseEvent & {
      kind: 'checked';
      root: string;
      revision: string | null;
      scope: 'all' | 'subset';
      unmatched: string[];
      rows: VerificationCheckRow[];
    })
  | (VerificationBaseEvent & { kind: 'reviewed'; root: string; revision: string; passed: boolean });

/** Optional structured outcome sent to offline observers; contains no tool arguments or result text. */
export interface VerificationObservation {
  namespace: string[];
  toolCallId: string;
  toolName: string;
  failed: boolean;
  events?: VerificationEvent[];
}

export interface VerificationRootState {
  root: string;
  revision?: string;
  paths: string[];
  uncertain: boolean;
  uncertainty?: string;
  checks: Map<string, VerificationCheckRow>;
  historicalChecks: Array<{ revision: string | null; rows: VerificationCheckRow[] }>;
  checkRevision?: string | null;
  checkScope?: 'all' | 'subset';
  unmatched: string[];
  reviewedRevision?: string;
}

export interface VerificationState {
  requestId?: string;
  roots: Map<string, VerificationRootState>;
  uncertain: boolean;
  repeatedRepairWarning?: string;
}

/** A compact, actionable summary of evidence that does not certify the current change. */
export function verificationNote(state: VerificationState): string {
  const parts: string[] = [];
  for (const root of state.roots.values()) {
    const location = root.paths[0] ?? root.root;
    const rows = [...root.checks.values()];
    const failed = rows.filter((row) => row.status === 'failed' || row.status === 'incomplete');
    const skipped = rows.filter((row) => row.status === 'skipped');
    const missing = rows.length === 0 || root.unmatched.length > 0 || root.checkScope === 'subset';
    const stale =
      (root.checkRevision !== undefined && root.revision !== undefined && root.checkRevision !== root.revision) ||
      (rows.length === 0 && root.historicalChecks.length > 0);
    const formatRows = (label: string, selected: VerificationCheckRow[]) => {
      if (!selected.length) {
        return;
      }

      const first = selected[0];
      parts.push(`${label} ${first.name} at ${first.location ?? location}${selected.length > 1 ? ` +${selected.length - 1}` : ''} [${root.root}]`);
    };

    if (failed.length) {
      formatRows('Failed:', failed);
    }

    if (skipped.length) {
      formatRows('Skipped:', skipped);
    }

    if (stale) {
      parts.push(`Stale checks [${root.root}]; changed ${location}.`);
    } else if (missing) {
      parts.push(
        `Checks missing${root.checkScope === 'subset' ? ' (subset scope)' : ''}${root.unmatched.length ? `: ${root.unmatched[0]}` : ''} [${root.root}]; changed ${location}.`
      );
    } else if (root.uncertain && !failed.length && !skipped.length) {
      parts.push(`Verification uncertain [${root.root}]; inspect ${location}.`);
    }
  }

  const note = parts.length ? `Verification needs attention: ${parts.join('; ')}.` : '';

  return note.length < 600 ? note : `${note.slice(0, 596)}…`;
}

const eventKey = (event: VerificationEvent): string => `${event.requestId}\u0000${event.namespace}\u0000${event.toolCallId}\u0000${event.ordinal}`;

type HistoryMessage = {
  id?: unknown;
  content?: unknown;
  additional_kwargs?: Record<string, unknown>;
  tool_calls?: Array<{ id?: string; name?: string }>;
};

const EVENT_LIMIT = 80;
const ROW_LIMIT = 80;
const TEXT_LIMIT = 180;

/** Stable request identity for checkpoint replay. Approval replies and steering do not start a request. */
export function requestIdForMessages(messages: readonly unknown[]): string | undefined {
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index] as HistoryMessage;
    if (messageKind(message) !== 'human' || isCompactionNote(message) || message.additional_kwargs?.steered === true) {
      continue;
    }

    if (typeof message.id === 'string' && message.id) {
      return message.id.slice(0, TEXT_LIMIT);
    }

    const source = typeof message.content === 'string' ? message.content : JSON.stringify(message.content ?? '');

    return createHash('sha256').update(`${index}\0${source}`).digest('hex').slice(0, 32);
  }

  return undefined;
}

function checkRow(value: unknown): VerificationCheckRow | undefined {
  if (!value || typeof value !== 'object') {
    return undefined;
  }

  const row = value as Partial<VerificationCheckRow>;
  if (
    typeof row.id !== 'string' ||
    typeof row.name !== 'string' ||
    !['passed', 'failed', 'skipped', 'incomplete'].includes(String(row.status)) ||
    !(typeof row.exitCode === 'number' || row.exitCode === null)
  ) {
    return undefined;
  }

  return {
    id: row.id.slice(0, TEXT_LIMIT),
    name: row.name.slice(0, TEXT_LIMIT),
    status: row.status as VerificationCheckRow['status'],
    exitCode: row.exitCode,
    ...(typeof row.location === 'string' ? { location: row.location.slice(0, TEXT_LIMIT) } : {}),
    ...(typeof row.diagnosticCode === 'string' ? { diagnosticCode: row.diagnosticCode.slice(0, TEXT_LIMIT) } : {})
  };
}

function eventOf(value: unknown): VerificationEvent | undefined {
  if (!value || typeof value !== 'object') {
    return undefined;
  }

  const event = value as Record<string, unknown>;
  if (
    event.version !== 1 ||
    typeof event.requestId !== 'string' ||
    !event.requestId ||
    typeof event.namespace !== 'string' ||
    typeof event.toolCallId !== 'string' ||
    !event.toolCallId ||
    !Number.isInteger(event.ordinal) ||
    (event.ordinal as number) < 0
  ) {
    return undefined;
  }

  const base = {
    version: 1 as const,
    requestId: event.requestId.slice(0, TEXT_LIMIT),
    namespace: event.namespace.slice(0, TEXT_LIMIT),
    toolCallId: event.toolCallId.slice(0, TEXT_LIMIT),
    ordinal: event.ordinal as number
  };
  if (event.kind === 'changed' && typeof event.root === 'string' && typeof event.revision === 'string' && Array.isArray(event.paths)) {
    const paths = event.paths
      .filter((path): path is string => typeof path === 'string')
      .slice(0, 40)
      .map((path) => path.slice(0, TEXT_LIMIT));

    return { ...base, kind: 'changed', root: event.root.slice(0, TEXT_LIMIT), revision: event.revision.slice(0, TEXT_LIMIT), paths };
  }

  if (event.kind === 'uncertain') {
    return {
      ...base,
      kind: 'uncertain',
      ...(typeof event.root === 'string' ? { root: event.root.slice(0, TEXT_LIMIT) } : {}),
      ...(typeof event.reason === 'string' ? { reason: event.reason.slice(0, TEXT_LIMIT) } : {})
    };
  }

  if (
    event.kind === 'checked' &&
    typeof event.root === 'string' &&
    (typeof event.revision === 'string' || event.revision === null) &&
    (event.scope === 'all' || event.scope === 'subset') &&
    Array.isArray(event.unmatched) &&
    Array.isArray(event.rows)
  ) {
    return {
      ...base,
      kind: 'checked',
      root: event.root.slice(0, TEXT_LIMIT),
      revision: typeof event.revision === 'string' ? event.revision.slice(0, TEXT_LIMIT) : null,
      scope: event.scope,
      unmatched: event.unmatched
        .filter((item): item is string => typeof item === 'string')
        .slice(0, ROW_LIMIT)
        .map((item) => item.slice(0, TEXT_LIMIT)),
      rows: event.rows
        .slice(0, ROW_LIMIT)
        .map(checkRow)
        .filter((row): row is VerificationCheckRow => !!row)
    };
  }

  if (event.kind === 'reviewed' && typeof event.root === 'string' && typeof event.revision === 'string' && typeof event.passed === 'boolean') {
    return { ...base, kind: 'reviewed', root: event.root.slice(0, TEXT_LIMIT), revision: event.revision.slice(0, TEXT_LIMIT), passed: event.passed };
  }

  return undefined;
}

function eligibleTool(toolName: string, kind: VerificationEvent['kind']): boolean {
  if (kind === 'checked') {
    return toolName === 'run_checks' || toolName === 'task';
  }

  if (kind === 'reviewed') {
    return toolName === 'task';
  }

  return ['write_file', 'edit_file', 'multi_edit', 'bash', 'bash_start', 'bash_status', 'bash_output', 'bash_kill', 'task'].includes(toolName);
}

/** Rebuilds current-request evidence only from validated app metadata on matching tool results in checkpoint history. */
export function verificationFor(messages: readonly unknown[]): VerificationState {
  const requestId = requestIdForMessages(messages);
  if (!requestId) {
    return { roots: new Map(), uncertain: false };
  }

  const callBatches = new Map<string, string>();
  const knownCalls = new Set<string>();
  for (const message of messages) {
    if (!AIMessage.isInstance(message)) {
      continue;
    }

    const ids = (message.tool_calls ?? []).map((call) => call.id).filter((id): id is string => !!id);
    for (const id of ids) {
      knownCalls.add(id);
    }

    if (ids.length > 1) {
      const batchId = [...ids].sort().join('\0');
      for (const id of ids) {
        callBatches.set(id, batchId);
      }
    }
  }

  const events: VerificationEvent[] = [];
  const batchEvents = new Map<string, VerificationEvent[]>();
  for (const candidate of messages) {
    if (!ToolMessage.isInstance(candidate) || candidate.status === 'error' || !candidate.name || !knownCalls.has(candidate.tool_call_id)) {
      continue;
    }

    const stored = candidate.additional_kwargs?.verificationEvents;
    if (!Array.isArray(stored)) {
      continue;
    }

    for (const raw of stored.slice(-EVENT_LIMIT)) {
      const event = eventOf(raw);
      if (!event || event.requestId !== requestId || !eligibleTool(candidate.name, event.kind)) {
        continue;
      }

      events.push(event);
      const batch = callBatches.get(candidate.tool_call_id);
      if (batch) {
        const entries = batchEvents.get(batch) ?? [];
        entries.push(event);
        batchEvents.set(batch, entries);
      }
    }
  }

  for (const [batch, batchEventsForCalls] of batchEvents) {
    const changedRoots = new Set(batchEventsForCalls.filter((event) => event.kind === 'changed').map((event) => event.root));
    const checkedRoots = new Set(batchEventsForCalls.filter((event) => event.kind === 'checked').map((event) => event.root));
    let ordinal = EVENT_LIMIT;
    for (const root of changedRoots) {
      if (checkedRoots.has(root)) {
        events.push({
          version: 1,
          kind: 'uncertain',
          requestId,
          namespace: 'batch',
          toolCallId: batch,
          ordinal: ordinal++,
          root,
          reason: 'write and check completed in one unordered tool batch'
        });
      }
    }
  }

  return { ...foldVerification(events), requestId };
}

/** Clears current evidence when a restored revision no longer describes the files on disk. */
export function revalidateVerification(state: VerificationState, currentRevisions: ReadonlyMap<string, string | null>): VerificationState {
  const roots = new Map<string, VerificationRootState>();
  let uncertain = state.uncertain;
  for (const [root, existing] of state.roots) {
    const current = currentRevisions.get(root);
    const hasCurrent = currentRevisions.has(root);
    const expected = existing.checkRevision ?? existing.revision;
    const isValid = hasCurrent && current !== null && (expected === undefined || expected === current);
    const restored: VerificationRootState = {
      ...existing,
      paths: [...existing.paths],
      checks: new Map(existing.checks),
      historicalChecks: [...existing.historicalChecks],
      unmatched: [...existing.unmatched]
    };
    if (!isValid) {
      if (restored.checks.size) {
        restored.historicalChecks.push({ revision: restored.checkRevision ?? null, rows: [...restored.checks.values()].map((row) => ({ ...row })) });
      }

      restored.checks.clear();
      restored.checkRevision = undefined;
      restored.reviewedRevision = undefined;
      restored.uncertain = true;
      restored.uncertainty = 'saved evidence does not match the current disk revision';
      uncertain = true;
    }

    roots.set(root, restored);
  }

  return { requestId: state.requestId, roots, uncertain };
}

function rootState(roots: Map<string, VerificationRootState>, root: string): VerificationRootState {
  let state = roots.get(root);
  if (!state) {
    state = { root, paths: [], uncertain: false, checks: new Map(), historicalChecks: [], unmatched: [] };
    roots.set(root, state);
  }

  return state;
}

/** Fold app-owned evidence for the latest request. Replayed event identities are ignored. */
export function foldVerification(events: readonly VerificationEvent[]): VerificationState {
  const roots = new Map<string, VerificationRootState>();
  const seen = new Set<string>();
  let requestId: string | undefined;
  let uncertain = false;
  let repeatedRepairWarning: string | undefined;
  const previousFailures = new Map<string, { identity: string; repairs: number }>();

  for (const event of events) {
    if (event.version !== 1 || !event.requestId) {
      continue;
    }

    if (requestId !== event.requestId) {
      requestId = event.requestId;
      roots.clear();
      seen.clear();
      previousFailures.clear();
      repeatedRepairWarning = undefined;
      uncertain = false;
    }

    const key = eventKey(event);
    if (seen.has(key)) {
      continue;
    }

    seen.add(key);

    if (event.kind === 'uncertain') {
      uncertain = true;
      if (event.root) {
        const state = rootState(roots, event.root);
        state.uncertain = true;
        state.uncertainty = event.reason;
      } else {
        for (const state of roots.values()) {
          state.uncertain = true;
          state.uncertainty = event.reason;
        }
      }

      continue;
    }

    const state = rootState(roots, event.root);
    if (event.kind === 'changed') {
      for (const [key, previousFailure] of previousFailures) {
        if (key.startsWith(`${event.root}\0`)) {
          previousFailure.repairs++;
        }
      }

      state.revision = event.revision;
      state.paths = [...new Set([...state.paths, ...event.paths])];
      if (state.checks.size) {
        state.historicalChecks.push({ revision: state.checkRevision ?? null, rows: [...state.checks.values()].map((row) => ({ ...row })) });
      }

      state.checks.clear();
      state.checkRevision = undefined;
      state.checkScope = undefined;
      state.unmatched = [];
      state.reviewedRevision = undefined;
      state.uncertain = false;
      state.uncertainty = undefined;
      continue;
    }

    if (event.kind === 'checked') {
      const current = state.revision;
      const matches = event.revision !== null && current !== undefined && event.revision === current;
      if (!matches) {
        state.historicalChecks.push({ revision: event.revision, rows: event.rows.map((row) => ({ ...row })) });
        state.uncertain = true;
        continue;
      }

      state.checkRevision = event.revision;
      state.checkScope = event.scope;
      state.unmatched = [...event.unmatched];
      for (const row of event.rows) {
        const previous = state.checks.get(row.id);
        if (!previous || row.status !== 'passed') {
          state.checks.set(row.id, { ...row });
        }

        const failureKey = `${event.root}\0${row.id}`;
        if (row.status === 'passed') {
          previousFailures.delete(failureKey);
          repeatedRepairWarning = undefined;
        } else if (row.status === 'failed') {
          const stableLocation = stableFailureLocation(row);
          if (!stableLocation) {
            previousFailures.delete(failureKey);
            repeatedRepairWarning = undefined;
            continue;
          }

          const identity = JSON.stringify([event.root, row.id, row.diagnosticCode ?? '', stableLocation]);
          const previousFailure = previousFailures.get(failureKey);
          if (previousFailure?.identity === identity && previousFailure.repairs >= 2) {
            repeatedRepairWarning = `The same failure remains at ${stableLocation} (${row.id}${row.diagnosticCode ? `, ${row.diagnosticCode}` : ''}) after two confirmed repairs. Inspect the failing test and its caller or setup.`;
          } else if (previousFailure?.identity !== identity) {
            repeatedRepairWarning = undefined;
          }

          previousFailures.set(failureKey, { identity, repairs: previousFailure?.identity === identity ? previousFailure.repairs : 0 });
        }
      }

      if (!matches || event.unmatched.length > 0 || event.rows.length === 0) {
        state.uncertain = true;
      }

      continue;
    }

    if (event.kind === 'reviewed') {
      if (event.passed && state.revision === event.revision) {
        state.reviewedRevision = event.revision;
      } else {
        state.reviewedRevision = undefined;
      }
    }
  }

  return { requestId, roots, uncertain, ...(repeatedRepairWarning ? { repeatedRepairWarning } : {}) };
}

function stableFailureLocation(row: VerificationCheckRow): string | undefined {
  const location = row.location?.trim();
  if (location) {
    return location.replace(/:\d+(?::\d+)?(?=$|\s|\))/g, '');
  }

  const name = row.name.trim();

  return name || undefined;
}
