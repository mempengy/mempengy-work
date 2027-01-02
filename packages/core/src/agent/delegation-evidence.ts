import type { SnapshotStore } from '../snapshots';
import type { CheckReport } from '../checks/run';
import { toolMessagesOf } from './messages';
import { requestIdForMessages, type VerificationCheckRow, type VerificationEvent } from './verification/verification';

export type FolderSnapshots = Pick<SnapshotStore, 'track' | 'diff'>;

/** What a delegated edit changed: the files, where they could be told apart, and the lines added to them. */
export interface HelperEdits {
  files: string[];
  lines: number;
}

export type Baseline = Map<string, string | null>;

export interface FolderRevision {
  before: string | null;
  after: string | null;
  paths?: string[];
}

export interface ChangesSince {
  changed: string[];
  edits: HelperEdits;
  revisions: Map<string, FolderRevision>;
}

export interface DelegationEventContext {
  callId: string;
  requestId?: string;
  namespace: string;
}

type VerificationDetails =
  | { kind: 'changed'; root: string; paths: string[]; revision: string }
  | { kind: 'uncertain'; root?: string; reason?: string }
  | { kind: 'checked'; root: string; revision: string | null; scope: 'all' | 'subset'; unmatched: string[]; rows: VerificationCheckRow[] }
  | { kind: 'reviewed'; root: string; revision: string; passed: boolean };

export async function takeBaseline(snapshots: FolderSnapshots | undefined, folders: string[]): Promise<Baseline> {
  return new Map(await Promise.all(folders.map(async (folder) => [folder, (await snapshots?.track(folder)) ?? null] as const)));
}

async function folderChanges(
  snapshots: FolderSnapshots | undefined,
  folder: string,
  before: string | null
): Promise<FolderRevision & { changed: boolean; files: string[]; lines: number }> {
  let after: string | null = null;
  try {
    after = (await snapshots?.track(folder)) ?? null;
  } catch {
    after = null;
  }

  if (before && after && before === after) {
    return { before, after, changed: false, files: [], lines: 0 };
  }

  if (!before || !after) {
    return { before, after, changed: true, files: [folder], lines: 0 };
  }

  try {
    const diff = await snapshots!.diff(folder, before, after);

    return {
      before,
      after,
      changed: true,
      ...(diff.truncated ? {} : { paths: diff.files.map((file) => file.path) }),
      files: diff.files.map((file) => `${folder}/${file.path}`),
      lines: diff.additions
    };
  } catch {
    return { before, after, changed: true, files: [folder], lines: 0 };
  }
}

/** What changed in each folder since the helper started, with the revisions used for check evidence. */
export async function changesSince(snapshots: FolderSnapshots | undefined, folders: string[], baseline: Baseline | undefined): Promise<ChangesSince> {
  const changed: string[] = [];
  const edits: HelperEdits = { files: [], lines: 0 };
  const revisions = new Map<string, FolderRevision>();
  for (const folder of folders) {
    const result = await folderChanges(snapshots, folder, baseline?.get(folder) ?? null);
    if (!result.changed) {
      continue;
    }

    changed.push(folder);
    revisions.set(folder, { before: result.before, after: result.after, ...(result.paths ? { paths: result.paths } : {}) });
    edits.files.push(...result.files);
    edits.lines += result.lines;
  }

  return { changed, edits, revisions };
}

function eventForCall(context: { callId: string; requestId: string; namespace: string }, ordinal: number, details: VerificationDetails): VerificationEvent {
  return {
    version: 1,
    requestId: context.requestId,
    namespace: context.namespace,
    toolCallId: context.callId,
    ordinal,
    ...details
  } as VerificationEvent;
}

export function requestContext(request: unknown): DelegationEventContext {
  const value = request as {
    messages?: unknown[];
    state?: { messages?: unknown[] };
    runtime?: { configurable?: { checkpoint_ns?: string } };
  };

  return {
    requestId: requestIdForMessages(value.messages ?? value.state?.messages ?? []),
    namespace: value.runtime?.configurable?.checkpoint_ns ?? 'lead',
    callId: ''
  };
}

export function uncertainForChanges(roots: string[], context: DelegationEventContext, reason: string): VerificationEvent[] {
  if (!context.requestId) {
    return [];
  }

  const eventContext = { ...context, requestId: context.requestId };

  return roots.map((root, ordinal) => eventForCall(eventContext, ordinal, { kind: 'uncertain', root, reason }));
}

interface RootEventsInput {
  root: string;
  revision: FolderRevision | undefined;
  report: CheckReport | undefined;
  snapshots: FolderSnapshots | undefined;
  context: { callId: string; requestId: string; namespace: string };
  startOrdinal: number;
}

async function checkedRevision(input: RootEventsInput): Promise<string | null> {
  try {
    return (await input.snapshots?.track(input.root)) ?? null;
  } catch {
    return null;
  }
}

async function eventsForRoot({ root, revision, report, snapshots, context, startOrdinal }: RootEventsInput): Promise<VerificationEvent[]> {
  if (!revision?.before || !revision.after || !revision.paths?.length) {
    return [
      eventForCall(context, startOrdinal, { kind: 'uncertain', root, reason: 'builder changes could not be compared with a reliable starting snapshot' })
    ];
  }

  const events: VerificationEvent[] = [eventForCall(context, startOrdinal, { kind: 'changed', root, paths: revision.paths, revision: revision.after })];
  const afterChecks = await checkedRevision({ root, revision, report, snapshots, context, startOrdinal });

  if (!report || !afterChecks || afterChecks !== revision.after) {
    events.push(
      eventForCall(context, startOrdinal + events.length, {
        kind: 'uncertain',
        root,
        reason: report ? 'root changed while delegated checks were running' : 'builder check report was unavailable'
      })
    );

    return events;
  }

  const rows = report.rows;
  events.push(
    eventForCall(context, startOrdinal + events.length, {
      kind: 'checked',
      root,
      revision: afterChecks,
      scope: report.scope,
      unmatched: report.unmatched,
      rows
    })
  );
  if (!rows.length || report.unmatched.length) {
    events.push(
      eventForCall(context, startOrdinal + events.length, {
        kind: 'uncertain',
        root,
        reason: !rows.length ? 'no recognized checks covered the changed folder' : 'some requested checks were unmatched'
      })
    );
  }

  return events;
}

/** Root-local revisions keep builder checks historical if a check or another writer changes files. */
interface DelegatedEventsInput {
  changed: string[];
  revisions: Map<string, FolderRevision>;
  reports: CheckReport[];
  snapshots: FolderSnapshots | undefined;
  context: DelegationEventContext;
}

export async function delegatedEvents({ changed, revisions, reports, snapshots, context }: DelegatedEventsInput): Promise<VerificationEvent[]> {
  if (!context.requestId) {
    return [];
  }

  const eventContext = { ...context, requestId: context.requestId };
  const events: VerificationEvent[] = [];
  for (const root of changed) {
    events.push(
      ...(await eventsForRoot({
        root,
        revision: revisions.get(root),
        report: reports.find((report) => report.root === root),
        snapshots,
        context: eventContext,
        startOrdinal: events.length
      }))
    );
  }

  return events;
}

/** Adds one deterministic evidence batch to the lead's task result, preserving previous metadata. */
export function appendVerificationEvents(result: unknown, events: VerificationEvent[]): void {
  const messages = toolMessagesOf(result);
  for (const message of messages) {
    const previous = Array.isArray(message.additional_kwargs?.verificationEvents) ? (message.additional_kwargs.verificationEvents as VerificationEvent[]) : [];
    message.additional_kwargs = { ...message.additional_kwargs, verificationEvents: [...previous, ...events] };
  }
}

export function appendHelperMetadata(result: unknown, edits: HelperEdits): void {
  for (const message of toolMessagesOf(result)) {
    message.additional_kwargs = { ...message.additional_kwargs, helperEdits: edits, wasChecked: false };
  }
}

export interface BuilderReportInput {
  result: unknown;
  report: string;
  edits: HelperEdits;
  wasChecked: boolean;
  reports: CheckReport[];
}

export function appendBuilderReport({ result, report, edits, wasChecked, reports }: BuilderReportInput): void {
  for (const message of toolMessagesOf(result)) {
    message.content = typeof message.content === 'string' ? `${message.content}\n\n${report}` : [...message.content, { type: 'text', text: report }];
    message.additional_kwargs = { ...message.additional_kwargs, helperEdits: edits, wasChecked, checkReports: reports };
  }
}
