import { randomUUID } from 'node:crypto';
import { createMiddleware, ToolMessage } from 'langchain';
import { limitsOf } from '@mempengy/shared/limits';
import { effectOf } from '@mempengy/shared/policy';
import { KEEP_RECENT, MIN_CHARS } from './clear-results';
import { textOf, toolMessagesOf } from './messages';
import { backendPathOf, filesScopeOf, foldersOf, rootFor } from './roots';
import { filesFor, type Workspace } from '../workspace';

interface CallLike {
  id?: unknown;
  name?: unknown;
  args?: Record<string, unknown>;
}

interface MsgLike {
  _getType?: () => string;
  name?: unknown;
  status?: unknown;
  content?: unknown;
  tool_call_id?: unknown;
  tool_calls?: CallLike[];
  additional_kwargs?: Record<string, unknown>;
}

interface ReadState {
  messages?: MsgLike[];
  /** Set once older messages were summarized: the model no longer sees those before the cut-off. */
  _summarizationEvent?: { cutoffIndex?: number };
}

interface ReadScope {
  keepRecent?: number;
  workspace?: string;
  folders?: string[];
  version?: string;
}

interface FileReadVersion {
  root: string;
  path: string;
  version: string;
}

export const DEDUP_PREFIX = '[Unchanged since your recent read_file';
const MAX_DEDUP_PATH = 300;

function readTarget(args: Record<string, unknown> | undefined, scope: ReadScope = {}): { root: string; path: string } | null {
  const path = pathArgument(args);
  if (!path) {
    return null;
  }

  if (!scope.workspace) {
    return { root: '', path: path.replace(/^\/+/, '') };
  }

  try {
    const at = rootFor(scope.workspace, scope.folders ?? [], path);

    return { root: at.root, path: at.path.replace(/^\/+/, '') };
  } catch {
    return null;
  }
}

function readKey(args: Record<string, unknown> | undefined, scope: ReadScope = {}): string | null {
  const target = readTarget(args, scope);
  if (!target) {
    return null;
  }

  const off = typeof args?.offset === 'number' ? args.offset : '';
  const lim = typeof args?.limit === 'number' ? args.limit : '';

  return JSON.stringify([target.root, target.path, off, lim]);
}

/** The file a tool call names, under either argument name. */
function pathArgument(args: { file_path?: unknown; path?: unknown } | undefined): string {
  if (typeof args?.file_path === 'string') {
    return args.file_path;
  }

  return typeof args?.path === 'string' ? args.path : '';
}

/**
 * True when an identical `read_file` call already succeeded within the last `KEEP_RECENT` tool results (so it is still
 * verbatim in the model's context, never cleared by `clearOldResults`), and no mutating tool ran after it.
 */
function asReadState(input: readonly unknown[] | ReadState): ReadState {
  return Array.isArray(input) ? { messages: input as MsgLike[] } : (input as ReadState);
}

function recentToolResults(state: ReadState, keepRecent: number): MsgLike[] {
  const messages = state.messages ?? [];
  const seen = messages.slice(Math.max(0, state._summarizationEvent?.cutoffIndex ?? 0));
  const toolMessages = seen.filter((message) => message._getType?.() === 'tool');
  const returnedIds = new Set(toolMessages.map((message) => (typeof message.tool_call_id === 'string' ? message.tool_call_id : '')).filter(Boolean));
  const latestCalls = seen.filter((message) => message._getType?.() === 'ai').at(-1)?.tool_calls ?? [];
  const pending = latestCalls.filter((call) => typeof call.id === 'string' && !returnedIds.has(call.id)).length;
  const slots = Math.max(0, Math.floor(keepRecent) - pending);

  return slots === 0 ? [] : toolMessages.slice(-slots);
}

/** Only identical successful reads still visible in the projected history can replace a real read. */
export function hasRecentUnchangedRead(input: readonly unknown[] | ReadState, args: Record<string, unknown>, scope: ReadScope = {}): boolean {
  return !!recentUnchangedRead(input, args, scope);
}

/** The known, version-matched read result that still proves the requested range is unchanged. */
function recentUnchangedRead(input: readonly unknown[] | ReadState, args: Record<string, unknown>, scope: ReadScope = {}): MsgLike | undefined {
  const target = readKey(args, scope);
  if (!target) {
    return undefined;
  }

  const state = asReadState(input);
  const callArgs = callArgsOf(state);

  for (const message of recentToolResults(state, scope.keepRecent ?? KEEP_RECENT).reverse()) {
    // Any tool that can modify files invalidates earlier reads (bash may also modify files).
    if (isMutatingResult(message)) {
      return undefined;
    }

    if (matchesRead(message, target, callArgs, scope)) {
      return message;
    }
  }

  return undefined;
}

function callArgsOf(state: ReadState): Map<string, Record<string, unknown>> {
  const cutoff = Math.max(0, state._summarizationEvent?.cutoffIndex ?? 0);
  const callArgs = new Map<string, Record<string, unknown>>();
  for (const message of (state.messages ?? []).slice(cutoff)) {
    for (const call of message.tool_calls ?? []) {
      if (typeof call?.id === 'string' && call.args && typeof call.args === 'object') {
        callArgs.set(call.id, call.args);
      }
    }
  }

  return callArgs;
}

function isMutatingResult(message: MsgLike): boolean {
  const name = String(message.name ?? '');

  return limitsOf(name).changes || effectOf(name) === 'shell';
}

function matchesRead(message: MsgLike, target: string, callArgs: Map<string, Record<string, unknown>>, scope: ReadScope): boolean {
  if (message.name !== 'read_file' || message.status === 'error') {
    return false;
  }

  const text = textOf(message.content);
  if (text.startsWith('[Earlier ') || text.startsWith(DEDUP_PREFIX)) {
    return false;
  }

  const id = typeof message.tool_call_id === 'string' ? message.tool_call_id : '';
  const previousArgs = callArgs.get(id);
  if (!previousArgs || readKey(previousArgs, scope) !== target) {
    return false;
  }

  if (!scope.version) {
    return true;
  }

  const stamped = message.additional_kwargs?.fileReadVersion as FileReadVersion | undefined;
  const targetPath = readTarget(previousArgs, scope);

  return !!stamped && !!targetPath && stamped.version === scope.version && stamped.root === targetPath.root && stamped.path === targetPath.path;
}

/** What a read of an artifact returned: the line that names it, and the text after the blank line. */
function splitArtifact(text: string): { id?: string; head: string; body: string } {
  const at = text.indexOf('\n\n');

  return { id: /^# artifact #(\d+) /.exec(text)?.[1], head: text.slice(0, at), body: at < 0 ? '' : text.slice(at + 2) };
}

/** The tool results the model still sees whole when this step's own results have joined them. */
function resultsInView(state: ReadState, keepRecent = KEEP_RECENT): MsgLike[] {
  return recentToolResults(state, keepRecent);
}

/**
 * An artifact read again while the same text is still in view: the text is left out. The artifact has been read by then, so an edit by
 * anyone since shows as a difference, and the first line (its version, who is editing it) is always the current one.
 */
export function withoutRepeatedText(result: ToolMessage, state: ReadState): ToolMessage {
  const { id, head, body } = splitArtifact(textOf(result.content));
  if (!id || body.length < MIN_CHARS) {
    return result;
  }

  const isInView = resultsInView(state).some((message) => {
    const earlier = message.name === 'artifact_read' ? splitArtifact(textOf(message.content)) : undefined;

    return earlier?.id === id && earlier.body === body;
  });

  return isInView
    ? new ToolMessage({
        content: `${head}\n\n[This text has not changed since your recent artifact_read of it. Refer to that earlier result.]`,
        tool_call_id: result.tool_call_id,
        name: result.name,
        status: result.status
      })
    : result;
}

interface ReadRequest {
  toolCall: { id?: string; args?: unknown };
  runtime: unknown;
  state: unknown;
}

/** The note that stands in for a `read_file` result the model still has, or undefined when the file must be read. */
async function repeatedFileRead(files: Workspace['files'], request: ReadRequest, keepRecent: number): Promise<ToolMessage | undefined> {
  const args = (request.toolCall.args ?? {}) as Record<string, unknown>;
  const config = (request.runtime as { configurable?: { workspace?: string; folders?: string[]; thread_id?: unknown } } | undefined)?.configurable;
  const workspace = config?.workspace;
  const shown = pathArgument(args);
  const messages = (request.state as { messages?: unknown[] } | undefined)?.messages;
  const source = workspace && shown && Array.isArray(messages) ? await repeatedReadSource(files, { request, args, workspace, shown, keepRecent }) : undefined;
  if (!source) {
    return undefined;
  }

  return new ToolMessage({
    content: source.content as ConstructorParameters<typeof ToolMessage>[0]['content'],
    tool_call_id: request.toolCall.id ?? randomUUID(),
    name: 'read_file',
    status: 'success',
    additional_kwargs: {
      ...source.additional_kwargs,
      deduplicatedReadFrom: source.tool_call_id,
      deduplicatedReadPath: shown.slice(0, MAX_DEDUP_PATH)
    }
  });
}

async function repeatedReadSource(
  files: Workspace['files'],
  {
    request,
    args,
    workspace,
    shown,
    keepRecent
  }: {
    request: ReadRequest;
    args: Record<string, unknown>;
    workspace: string;
    shown: string;
    keepRecent: number;
  }
): Promise<MsgLike | undefined> {
  const config = (request.runtime as { configurable?: { workspace?: string; folders?: string[]; thread_id?: unknown } } | undefined)?.configurable;
  const messages = (request.state as { messages?: unknown[] } | undefined)?.messages;
  if (!Array.isArray(messages)) {
    return undefined;
  }

  const scope = await freshnessScope(files, {
    workspace,
    folders: foldersOf({ configurable: config }),
    shown,
    thread: config?.thread_id ? String(config.thread_id) : '',
    keepRecent
  });
  if (!scope?.version) {
    return undefined;
  }

  const state = (request.state ?? {}) as ReadState;
  const source = recentUnchangedRead({ ...state, messages: messages as MsgLike[] }, args, scope);

  return source && typeof source.tool_call_id === 'string' ? source : undefined;
}

async function freshnessScope(
  files: Workspace['files'],
  {
    workspace,
    folders,
    shown,
    thread,
    keepRecent
  }: {
    workspace: string;
    folders: string[];
    shown: string;
    thread: string;
    keepRecent: number;
  }
): Promise<ReadScope | undefined> {
  try {
    const at = rootFor(workspace, folders, shown);
    const version = await files({ workspace, folders }).currentVersion(backendPathOf(at, shown), thread);

    return version ? { keepRecent, workspace, folders, version } : undefined;
  } catch {
    // Path outside workspace or unreadable: let the real tool handle it.
    return undefined;
  }
}

async function rememberReadVersion<Result>(files: Workspace['files'], result: Result, request: ReadRequest): Promise<Result> {
  const args = (request.toolCall.args ?? {}) as Record<string, unknown>;
  const config = (request.runtime as { configurable?: { workspace?: string; folders?: string[]; thread_id?: unknown } } | undefined)?.configurable;
  if (!config?.workspace) {
    return result;
  }

  const shown = pathArgument(args);
  if (!shown) {
    return result;
  }

  try {
    const at = rootFor(config.workspace, config.folders ?? [], shown);
    const version = await files(filesScopeOf({ configurable: config })).currentVersion(
      backendPathOf(at, shown),
      config.thread_id ? String(config.thread_id) : ''
    );
    if (!version) {
      return result;
    }

    for (const message of toolMessagesOf(result)) {
      if (message.name !== 'read_file' || message.status === 'error') {
        continue;
      }

      const content = textOf(message.content);
      if (content.startsWith('[Earlier ') || content.startsWith(DEDUP_PREFIX)) {
        continue;
      }

      message.additional_kwargs = {
        ...message.additional_kwargs,
        fileReadVersion: { root: at.root, path: at.path.replace(/^\/+/, ''), version } satisfies FileReadVersion
      };
    }
  } catch {
    // A path that cannot be resolved receives no freshness evidence.
  }

  return result;
}

/**
 * Skips redundant `read_file` calls when the exact same file range was already read in the recent uncapped window,
 * no mutating tool ran in between, and the file has not changed on disk. An artifact is read, and its text left out when it is the same.
 */
export function dedupeReads(keepRecent = KEEP_RECENT, files: Workspace['files'] = filesFor) {
  return createMiddleware({
    name: 'dedupeReads',
    wrapToolCall: async (request, handler) => {
      if (request.toolCall.name === 'artifact_read') {
        const result = await handler(request);

        return ToolMessage.isInstance(result) ? withoutRepeatedText(result, (request.state ?? {}) as ReadState) : result;
      }

      if (request.toolCall.name !== 'read_file') {
        return handler(request);
      }

      const repeated = await repeatedFileRead(files, request, keepRecent);
      if (repeated) {
        return repeated;
      }

      const result = await handler(request);

      return rememberReadVersion(files, result, request);
    }
  });
}
