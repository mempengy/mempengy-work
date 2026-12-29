// Reads what a model call used from the provider's answer as it passes through, streamed or whole. What a container says it used counts
// for nothing. The counts are those the models' own libraries take from the same answers.
import { isRecord } from '@mempengy/shared/guards';
import { JsonScanner } from './json-scanner';

export interface TokenCounts {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  reported: boolean;
}

const USAGE_PATHS = ['usage', 'response.usage', 'message.usage', 'usageMetadata'];
/** Ollama's own. */
const COUNT_PATHS = ['eval_count', 'prompt_eval_count'];
const MODEL_PATHS = ['model', 'modelVersion', 'message.model', 'response.model'];
const WANTED = new Set([...USAGE_PATHS, ...COUNT_PATHS, ...MODEL_PATHS]);

const countIn = (record: Record<string, unknown>, key: string): number | undefined =>
  typeof record[key] === 'number' && Number.isFinite(record[key]) && (record[key] as number) >= 0 ? (record[key] as number) : undefined;

/** The count under the first of the names that holds one, or none. */
function firstCount(usage: Record<string, unknown>, keys: string[]): number {
  const key = keys.find((each) => countIn(usage, each) !== undefined);

  return key ? countIn(usage, key)! : 0;
}

/** Google counts cached tokens beside the prompt's, and they are part of it. */
function googleCounts(usage: Record<string, unknown>) {
  const input = countIn(usage, 'promptTokenCount') ?? 0;
  const cached = countIn(usage, 'cachedContentTokenCount') ?? 0;

  return { input, output: countIn(usage, 'candidatesTokenCount') ?? 0, cacheRead: cached <= input ? cached : 0, cacheWrite: 0 };
}

/** Anthropic counts what the cache served and stored beside the input; OpenAI and those like it count it inside. */
function countsOf(usage: Record<string, unknown>) {
  if ('promptTokenCount' in usage || 'candidatesTokenCount' in usage) {
    return googleCounts(usage);
  }

  const input = firstCount(usage, ['input_tokens', 'prompt_tokens', 'prompt_eval_count']);
  const output = firstCount(usage, ['output_tokens', 'completion_tokens', 'eval_count']);
  const read = countIn(usage, 'cache_read_input_tokens');
  const written = countIn(usage, 'cache_creation_input_tokens');
  if (read !== undefined || written !== undefined) {
    return { input: input + (read ?? 0) + (written ?? 0), output, cacheRead: read ?? 0, cacheWrite: written ?? 0 };
  }

  const found = usage.prompt_tokens_details ?? usage.input_tokens_details;
  const details = isRecord(found) ? found : {};

  return { input, output, cacheRead: countIn(details, 'cached_tokens') ?? 0, cacheWrite: countIn(details, 'cache_write_tokens') ?? 0 };
}

/** Feeds the scanner the JSON of the `data:` lines of server-sent events, however the text is cut. */
function createEventReader(scanner: JsonScanner): (text: string) => void {
  /** Where in a line the text is. */
  let line: 'start' | 'data' | 'other' = 'start';
  let start = '';

  const takeStart = (character: string) => {
    start += character;
    if (character === '\n') {
      // A blank line ends an event.
      if (!start.trim()) {
        scanner.reset();
      }

      start = '';
    } else if (!'data:'.startsWith(start)) {
      line = 'other';
    } else if (start === 'data:') {
      line = 'data';
    }
  };

  /** The rest of a line, from `from`. Returns where it was read to. */
  const takeRest = (text: string, from: number) => {
    const end = text.indexOf('\n', from);
    const piece = text.slice(from, end < 0 ? text.length : end + 1);
    if (line === 'data') {
      scanner.push(piece);
    }

    if (end >= 0) {
      line = 'start';
      start = '';
    }

    return from + piece.length;
  };

  return (text) => {
    let at = 0;
    while (at < text.length) {
      if (line === 'start') {
        takeStart(text[at++]);
      } else {
        at = takeRest(text, at);
      }
    }
  };
}

/** `contentType` says how the answer is framed: server-sent events carry their JSON in `data:` lines. */
export function createUsageMeter(contentType = '') {
  /** A later message of a stream adds to and replaces an earlier one; what it leaves out or nulls stays. */
  const usage: Record<string, unknown> = {};
  let model: string | undefined;
  const scanner = new JsonScanner(WANTED, (path, value) => {
    if (MODEL_PATHS.includes(path)) {
      model = typeof value === 'string' && value ? value : model;
    } else if (COUNT_PATHS.includes(path)) {
      usage[path] = value;
    } else if (isRecord(value)) {
      for (const [key, each] of Object.entries(value)) {
        if (each !== null) {
          usage[key] = each;
        }
      }
    }
  });
  const decoder = new TextDecoder();
  const takeText = contentType.includes('text/event-stream') ? createEventReader(scanner) : (text: string) => scanner.push(text);

  return {
    take(chunk: Uint8Array): void {
      takeText(decoder.decode(chunk, { stream: true }));
    },
    finish(): TokenCounts & { model?: string } {
      takeText(decoder.decode());
      const counts = countsOf(usage);

      return { ...counts, reported: counts.input + counts.output > 0, ...(model ? { model } : {}) };
    }
  };
}
