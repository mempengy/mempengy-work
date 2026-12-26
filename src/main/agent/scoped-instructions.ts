import { createHash } from 'node:crypto';
import { existsSync, lstatSync, realpathSync, readFileSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { randomUUID } from 'node:crypto';
import { ToolMessage } from '@langchain/core/messages';
import { createMiddleware } from 'langchain';
import { MAX_INSTRUCTIONS, PROJECT_FILE, PROJECT_FILE_ALIASES } from '../instructions';
import { editedPath } from '../../shared/policy';
import { textOf, toolMessagesOf } from './messages';
import { rootFor } from './roots';

export type ScopedTargetKind = 'file' | 'directory';

export interface ScopedInstruction {
  root: string;
  directory: string;
  path: string;
  version: string;
  text: string;
  truncated: boolean;
}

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

function rulesFor(runtime: unknown, path: string, kind: ScopedTargetKind): ScopedInstruction[] {
  const configurable =
    (runtime as { configurable?: unknown; config?: { configurable?: unknown } } | undefined)?.configurable ??
    (runtime as { config?: { configurable?: unknown } } | undefined)?.config?.configurable;
  const options = (configurable ?? {}) as { workspace?: unknown; folders?: unknown };
  if (typeof options.workspace !== 'string') {
    return [];
  }
  const folders = Array.isArray(options.folders) ? options.folders.filter((folder): folder is string => typeof folder === 'string') : [];
  return resolveScopedInstructions(options.workspace, folders, path, kind);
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
export function scopedInstructionsMiddleware(isPlanning?: (threadId: string) => boolean) {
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

      const rules = rulesFor(request.runtime, path, readTarget?.kind ?? 'file');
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

const inside = (path: string, base: string): boolean => {
  const rest = relative(base, path);

  return rest === '' || (!rest.startsWith('..') && !isAbsolute(rest));
};

/** Resolve only instructions that apply below the already-loaded root instructions. */
export function resolveScopedInstructions(mainRoot: string, addedRoots: string[], givenPath: string, targetKind: ScopedTargetKind): ScopedInstruction[] {
  const selection = rootFor(mainRoot, addedRoots, givenPath);
  let permittedRoot: string;
  let rootPath: string;
  try {
    permittedRoot = realpathSync(selection.root);
    const given = selection.added ? selection.path : givenPath.replace(/^[/\\]+/, '');
    rootPath = resolve(permittedRoot, given || '.');
    if (!inside(rootPath, permittedRoot)) {
      return [];
    }
  } catch {
    return [];
  }

  // Virtual app routes are not project paths. `.git` is never a source of local guidance.
  const relativeTarget = relative(permittedRoot, rootPath);
  const targetParts = relativeTarget.split(sep);
  if (targetParts.some((part) => part === '.git') || ['conversation_history', 'large_tool_results', 'skills'].includes(targetParts[0])) {
    return [];
  }

  let start = targetKind === 'file' ? dirname(rootPath) : rootPath;
  if (!inside(start, permittedRoot)) {
    return [];
  }

  // A new file or directory has no local rule yet; start at its nearest existing directory.
  while (!existsSync(start)) {
    const parent = dirname(start);
    if (parent === start || !inside(parent, permittedRoot)) {
      return [];
    }
    start = parent;
  }
  try {
    const stat = lstatSync(start);
    if (!stat.isDirectory()) {
      return [];
    }
    start = realpathSync(start);
    if (!inside(start, permittedRoot)) {
      return [];
    }
  } catch {
    return [];
  }

  const directories: string[] = [];
  for (let directory = start; inside(directory, permittedRoot) && directory !== permittedRoot; directory = dirname(directory)) {
    try {
      const realDirectory = realpathSync(directory);
      if (!inside(realDirectory, permittedRoot)) {
        break;
      }
      if (realDirectory !== directory) {
        directory = realDirectory;
      }
      directories.push(directory);
    } catch {
      break;
    }
  }
  directories.reverse();

  const found: { instruction: Omit<ScopedInstruction, 'text' | 'truncated'>; sourceText: string }[] = [];
  for (const directory of directories) {
    let instructionPath: string | undefined;
    for (const name of [PROJECT_FILE, ...PROJECT_FILE_ALIASES]) {
      const candidate = resolve(directory, name);
      try {
        const stat = lstatSync(candidate);
        if (!stat.isFile() && !stat.isSymbolicLink()) {
          continue;
        }
        if (!inside(realpathSync(candidate), permittedRoot)) {
          continue;
        }
        instructionPath = candidate;
        break;
      } catch {
        // Missing or unreadable candidate; continue to the documented alias.
      }
    }
    if (!instructionPath) {
      continue;
    }
    try {
      const content = readFileSync(instructionPath, 'utf8');
      const relDirectory = relative(permittedRoot, directory) || '.';
      found.push({
        instruction: {
          root: selection.root,
          directory: relDirectory,
          path: instructionPath,
          version: createHash('sha256').update(content).digest('hex')
        },
        sourceText: content
      });
    } catch {
      // A file may disappear or become unreadable between its safety check and read.
    }
  }

  // Spend the shared budget from the target outward so the closest rules survive overflow.
  let remaining = MAX_INSTRUCTIONS;
  const textByPath = new Map<string, { text: string; truncated: boolean }>();
  for (const item of [...found].reverse()) {
    const text = item.sourceText.slice(0, remaining);
    remaining -= text.length;
    textByPath.set(item.instruction.path, { text, truncated: text.length < item.sourceText.length });
  }

  return found.map(({ instruction }) => ({
    ...instruction,
    ...(textByPath.get(instruction.path) ?? { text: '', truncated: true })
  }));
}
