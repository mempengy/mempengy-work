import { createMiddleware, ToolMessage } from 'langchain';
import { textOf } from './messages';
import { DEDUP_PREFIX } from './read-dedup';

interface FileReadVersion {
  root: string;
  path: string;
  version: string;
}

interface DeduplicatedRead {
  sourceId: string;
  path: string;
}

type ProjectedMessage = {
  tool_calls?: Array<{ id?: unknown }>;
};

function dedupeSource(message: ToolMessage): DeduplicatedRead | undefined {
  const sourceId = message.additional_kwargs?.deduplicatedReadFrom;
  const path = message.additional_kwargs?.deduplicatedReadPath;

  return typeof sourceId === 'string' && typeof path === 'string' ? { sourceId, path } : undefined;
}

function versionOf(message: ToolMessage): FileReadVersion | undefined {
  const version = message.additional_kwargs?.fileReadVersion as FileReadVersion | undefined;

  return version && typeof version.root === 'string' && typeof version.path === 'string' && typeof version.version === 'string' ? version : undefined;
}

interface SourceCheck {
  source?: ToolMessage;
  repeated: ToolMessage;
  repeatedIndex: number;
  sourceIndex?: number;
  visibleCalls: Set<string>;
}

function isVisibleSource({ source, repeated, repeatedIndex, sourceIndex, visibleCalls }: SourceCheck): boolean {
  if (!source || source === repeated || sourceIndex === undefined || sourceIndex >= repeatedIndex || !visibleCalls.has(source.tool_call_id)) {
    return false;
  }

  if (
    source.name !== 'read_file' ||
    source.status === 'error' ||
    textOf(source.content).startsWith('[Earlier ') ||
    textOf(source.content).startsWith(DEDUP_PREFIX)
  ) {
    return false;
  }

  const sourceVersion = versionOf(source);
  const repeatedVersion = versionOf(repeated);

  return (
    !!sourceVersion &&
    !!repeatedVersion &&
    sourceVersion.root === repeatedVersion.root &&
    sourceVersion.path === repeatedVersion.path &&
    sourceVersion.version === repeatedVersion.version &&
    textOf(source.content) === textOf(repeated.content)
  );
}

function visibleIndexes(messages: readonly unknown[]): { tools: Map<string, { message: ToolMessage; index: number }>; calls: Set<string> } {
  const tools = new Map<string, { message: ToolMessage; index: number }>();
  const calls = new Set<string>();
  messages.forEach((raw, index) => {
    if (ToolMessage.isInstance(raw)) {
      tools.set(raw.tool_call_id, { message: raw, index });
    }

    for (const call of (raw as ProjectedMessage).tool_calls ?? []) {
      if (typeof call.id === 'string') {
        calls.add(call.id);
      }
    }
  });

  return { tools, calls };
}

function shortenIfSourceVisible(message: unknown, index: number, indexes: ReturnType<typeof visibleIndexes>): ToolMessage | undefined {
  if (!ToolMessage.isInstance(message) || message.name !== 'read_file' || message.status === 'error') {
    return undefined;
  }

  const dedupe = dedupeSource(message);
  if (!dedupe) {
    return undefined;
  }

  const source = indexes.tools.get(dedupe.sourceId);
  if (!isVisibleSource({ source: source?.message, repeated: message, repeatedIndex: index, sourceIndex: source?.index, visibleCalls: indexes.calls })) {
    return undefined;
  }

  return new ToolMessage({
    content: `${DEDUP_PREFIX} of ${dedupe.path}. Refer to that earlier result instead of re-reading it.]`,
    tool_call_id: message.tool_call_id,
    name: message.name,
    status: message.status,
    additional_kwargs: message.additional_kwargs
  });
}

/** Shortens a copied read only when its source and tool call survived the final model projection. */
export function projectDeduplicatedReads() {
  return createMiddleware({
    name: 'projectDeduplicatedReads',
    wrapModelCall: (request, handler) => {
      const messages = request.messages ?? [];
      const indexes = visibleIndexes(messages);
      let changed = false;
      const projected = messages.map((message, index) => {
        const shortened = shortenIfSourceVisible(message, index, indexes);
        if (shortened) {
          changed = true;

          return shortened;
        }

        return message;
      });

      return handler(changed ? { ...request, messages: projected } : request);
    }
  });
}
