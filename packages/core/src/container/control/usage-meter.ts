// Reads what a model call used from the provider's answer as it passes through, streamed or whole. What a container says it used counts
// for nothing.
import { isRecord } from '@mempengy/shared/guards';

export interface TokenCounts {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  reported: boolean;
}

/** An answer longer than this is not read for usage past it: the counts of a stream come line by line and are not affected. */
const MAX_HELD = 8 * 1024 * 1024;

const numberIn = (record: Record<string, unknown>, key: string): number | undefined =>
  typeof record[key] === 'number' && Number.isFinite(record[key]) && (record[key] as number) >= 0 ? (record[key] as number) : undefined;

const recordIn = (value: unknown, key: string): Record<string, unknown> | undefined =>
  isRecord(value) && isRecord(value[key]) ? (value[key] as Record<string, unknown>) : undefined;

/** Anthropic's, OpenAI's and compatible shapes. Anthropic counts what the cache served beside the input; the others count it inside. */
function readUsage(usage: Record<string, unknown>, counts: TokenCounts): void {
  const cacheRead = numberIn(usage, 'cache_read_input_tokens');
  const cacheWrite = numberIn(usage, 'cache_creation_input_tokens');
  const input = numberIn(usage, 'input_tokens') ?? numberIn(usage, 'prompt_tokens');
  const output = numberIn(usage, 'output_tokens') ?? numberIn(usage, 'completion_tokens');
  const details = recordIn(usage, 'prompt_tokens_details') ?? recordIn(usage, 'input_tokens_details');
  if (input !== undefined) {
    counts.input = input + (cacheRead ?? 0) + (cacheWrite ?? 0);
  }

  counts.output = output ?? counts.output;
  counts.reported ||= input !== undefined || output !== undefined;
  counts.cacheRead = cacheRead ?? (details && numberIn(details, 'cached_tokens')) ?? counts.cacheRead;
  counts.cacheWrite = cacheWrite ?? counts.cacheWrite;
}

function readGoogleUsage(usage: Record<string, unknown>, counts: TokenCounts): void {
  counts.input = numberIn(usage, 'promptTokenCount') ?? counts.input;
  counts.output = (numberIn(usage, 'candidatesTokenCount') ?? 0) + (numberIn(usage, 'thoughtsTokenCount') ?? 0);
  counts.cacheRead = numberIn(usage, 'cachedContentTokenCount') ?? counts.cacheRead;
  counts.reported = true;
}

/** Takes the counts of one message of an answer, in any of the providers' shapes, over what was read before. */
function readCounts(message: unknown, counts: TokenCounts): void {
  if (!isRecord(message)) {
    return;
  }

  const usage = recordIn(message, 'usage') ?? recordIn(recordIn(message, 'response'), 'usage') ?? recordIn(recordIn(message, 'message'), 'usage');
  if (usage) {
    readUsage(usage, counts);
  }

  const google = recordIn(message, 'usageMetadata');
  if (google) {
    readGoogleUsage(google, counts);
  }

  // Ollama's own.
  const evaluated = numberIn(message, 'eval_count');
  if (evaluated !== undefined) {
    counts.input = numberIn(message, 'prompt_eval_count') ?? counts.input;
    counts.output = evaluated;
    counts.reported = true;
  }
}

function parse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

export function createUsageMeter() {
  const counts: TokenCounts = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reported: false };
  const decoder = new TextDecoder();
  let held = '';

  const readLine = (line: string) => {
    // Server-sent events carry `data:` lines; Ollama sends one JSON object a line.
    const text = line.startsWith('data:') ? line.slice(5).trim() : line.trim();
    if (text.startsWith('{')) {
      readCounts(parse(text), counts);
    }
  };

  return {
    take(chunk: Uint8Array): void {
      held += decoder.decode(chunk, { stream: true });
      // A whole JSON answer may run over many lines, so it is kept; lines of a stream are read and dropped.
      if (!held.trimStart().startsWith('{') && !held.trimStart().startsWith('[')) {
        const lines = held.split('\n');
        held = lines.pop()!;
        lines.forEach(readLine);
      }

      if (held.length > MAX_HELD) {
        held = held.slice(-1024);
      }
    },
    finish(): TokenCounts {
      held += decoder.decode();
      const whole = parse(held);
      if (whole !== undefined) {
        for (const message of Array.isArray(whole) ? whole : [whole]) {
          readCounts(message, counts);
        }
      } else {
        held.split('\n').forEach(readLine);
      }

      held = '';

      return counts;
    }
  };
}
