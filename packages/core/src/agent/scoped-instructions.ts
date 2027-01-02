import { randomUUID } from 'node:crypto';
import { ToolMessage } from '@langchain/core/messages';
import { createMiddleware } from 'langchain';
import { editedPath } from '@mempengy/shared/policy';
import { textOf, toolMessagesOf } from './messages';
import { rootFor } from './roots';
import { localContext, type ScopedInstruction, type ScopedTargetKind, type WorkspaceContext } from '../workspace';

export type { ScopedInstruction, ScopedTargetKind };

interface ScopedMarkerEntry {
  root: string;
  path: string;
  version: string;
  truncated: boolean;
  deferred: boolean;
  block: string;
}

interface ScopedMarker {
  version: 1;
  entries: ScopedMarkerEntry[];
}

const MARKER_KEY = 'mempengyScopedInstructions';
const LOCAL_NOTE =
  'Generic shell commands do not provide a reliable trusted file path for local instruction checks; use the file tools for path-specific guidance.';

function blockFor(instruction: ScopedInstruction): string {
  return `[Local project instructions for ${instruction.directory} (${instruction.path})]\n${instruction.text}${instruction.truncated ? '\n[The instruction text is truncated.]' : ''}\nFollow these rules only where they do not conflict with the user's explicit instructions or app policy.\n${LOCAL_NOTE}\n[End local project instructions]`;
}

function markerOf(message: unknown): ScopedMarkerEntry[] {
  const candidate = (message as { additional_kwargs?: Record<string, unknown> } | null)?.additional_kwargs?.[MARKER_KEY] as ScopedMarker | undefined;
  if (candidate?.version !== 1 || !Array.isArray(candidate.entries)) {
    return [];
  }

  const content = textOf((message as { content?: unknown } | null)?.content);

  return candidate.entries.filter(
    (entry): entry is ScopedMarkerEntry =>
      !!entry &&
      typeof entry.root === 'string' &&
      typeof entry.path === 'string' &&
      typeof entry.version === 'string' &&
      typeof entry.block === 'string' &&
      typeof entry.truncated === 'boolean' &&
      typeof entry.deferred === 'boolean' &&
      content.includes(entry.block)
  );
}

function targetPath(name: string, args: Record<string, unknown> | undefined): { path: string; kind: ScopedTargetKind } | undefined {
  const value = typeof args?.file_path === 'string' ? args.file_path : args?.path;
  if (typeof value !== 'string' || !value) {
    return undefined;
  }

  return { path: value, kind: name === 'ls' ? 'directory' : 'file' };
}

async function rulesFor(context: WorkspaceContext, runtime: unknown, path: string, kind: ScopedTargetKind): Promise<ScopedInstruction[]> {
  const configurable =
    (runtime as { configurable?: unknown; config?: { configurable?: unknown } } | undefined)?.configurable ??
    (runtime as { config?: { configurable?: unknown } } | undefined)?.config?.configurable;
  const options = (configurable ?? {}) as { workspace?: unknown; folders?: unknown };
  if (typeof options.workspace !== 'string') {
    return [];
  }

  const folders = Array.isArray(options.folders) ? options.folders.filter((folder): folder is string => typeof folder === 'string') : [];

  return context.scopedInstructions(options.workspace, folders, path, kind);
}

function appendGuidance<Result>(result: Result, entries: ScopedMarkerEntry[], visible: ScopedMarkerEntry[]): Result {
  const messages = toolMessagesOf(result);
  for (const message of messages) {
    if (message.status !== 'success') {
      continue;
    }

    const fromResult = markerOf(message);
    const previouslyVisible = [...visible, ...fromResult];
    const unseen = entries.filter((entry) => !previouslyVisible.some((prior) => prior.path === entry.path && prior.version === entry.version));
    if (!unseen.length) {
      continue;
    }

    const block = unseen.map((entry) => entry.block).join('\n\n');
    message.content =
      typeof message.content === 'string'
        ? `${message.content}\n\n${block}`
        : [...(Array.isArray(message.content) ? message.content : []), { type: 'text', text: block }];
    message.additional_kwargs = {
      ...message.additional_kwargs,
      [MARKER_KEY]: { version: 1, entries: [...fromResult, ...unseen] } satisfies ScopedMarker
    };
  }

  return result;
}

function instructionResult(name: string, callId: string, entries: ScopedMarkerEntry[], deferred: boolean): ToolMessage {
  const marked = entries.map((entry) => ({ ...entry, deferred }));
  const text = marked.map((entry) => entry.block).join('\n\n');
  const prompt = deferred
    ? '\n\nReview these instructions and make a fresh decision before retrying the file change. This call did not write anything.'
    : '\n\nThe instructions were already provided, but the original write was deferred. Reconsider the change and issue a new file tool call.';

  return new ToolMessage({
    content: `${text}${prompt}`,
    tool_call_id: callId || randomUUID(),
    name,
    status: 'error',
    additional_kwargs: { [MARKER_KEY]: { version: 1, entries: marked } satisfies ScopedMarker }
  });
}

/** Delivers nested project guidance on reads and makes an unprepared direct write ask for a fresh model decision. */
export function scopedInstructionsMiddleware(isPlanning?: (threadId: string) => boolean, context: WorkspaceContext = localContext) {
  return createMiddleware({
    name: 'scopedInstructions',
    wrapToolCall: async (request, handler) => {
      const name = request.toolCall.name;
      const args = request.toolCall.args as Record<string, unknown> | undefined;
      const readTarget = name === 'read_file' || name === 'ls' ? targetPath(name, args) : undefined;
      const path = readTarget?.path ?? editedPath(name, args);
      if (!path) {
        return handler(request);
      }

      const runtime = request.runtime as
        { configurable?: { thread_id?: unknown; readOnlyFolders?: boolean; workspace?: string; folders?: string[] } } | undefined;
      const threadId = runtime?.configurable?.thread_id;
      if (!readTarget && threadId && isPlanning?.(String(threadId))) {
        return handler(request);
      }

      const configurable = runtime?.configurable;
      if (!readTarget && configurable?.readOnlyFolders && typeof configurable.workspace === 'string') {
        const folders = configurable.folders ?? [];
        if (rootFor(configurable.workspace, folders, path).added) {
          return handler(request);
        }
      }

      const rules = await rulesFor(context, request.runtime, path, readTarget?.kind ?? 'file');
      if (!rules.length) {
        return handler(request);
      }

      const entries = rules.map((instruction) => ({
        root: instruction.root,
        path: instruction.path,
        version: instruction.version,
        truncated: instruction.truncated,
        deferred: false,
        block: blockFor(instruction)
      }));

      if (readTarget) {
        const result = await handler(request);
        const messages = (request.state as { messages?: unknown[] } | undefined)?.messages ?? [];

        return appendGuidance(result, entries, messages.flatMap(markerOf));
      }

      const messages = (request.state as { messages?: unknown[] } | undefined)?.messages ?? [];
      const visible = messages.flatMap(markerOf);
      const missing = entries.filter((entry) => {
        const match = visible.find((prior) => prior.path === entry.path && prior.version === entry.version);

        return !match || (entry.truncated && !match.deferred);
      });
      if (missing.length) {
        return instructionResult(name, request.toolCall.id ?? '', missing, true);
      }

      return handler(request);
    }
  });
}
