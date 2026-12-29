// What a request to a model provider asks, read from the request as the provider reads it.
import { isRecord } from '@mempengy/shared/guards';

const MAX_NAME = 200;
/** The paths that have a model write. Their calls are recorded even when the answer says nothing of tokens. */
const GENERATION = /\/(messages|chat\/completions|completions|responses|api\/chat|api\/generate)\/?$|:(generateContent|streamGenerateContent)$/;

export const isGeneration = (method: string, target: URL): boolean => method === 'POST' && GENERATION.test(target.pathname);

export function parseBody(body: Buffer | undefined): Record<string, unknown> | undefined {
  if (!body?.length) {
    return undefined;
  }

  try {
    const parsed: unknown = JSON.parse(body.toString('utf8'));

    return isRecord(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

/** The model asked for: Google names it in the path, the others in the body's own `model`. */
export function requestedModel(target: URL, body: Record<string, unknown> | undefined): string | undefined {
  const inPath = /\/models\/([^/:]+):/.exec(target.pathname)?.[1];
  let named: unknown = body?.model;
  if (inPath) {
    try {
      named = decodeURIComponent(inPath);
    } catch {
      named = inPath;
    }
  }

  return typeof named === 'string' && named ? named.slice(0, MAX_NAME) : undefined;
}

/**
 * OpenAI's chat completions say what a streamed answer used only when asked to. The models' libraries ask; a request that does not
 * would go uncounted, so it is made to. Nothing when the body can go as it is.
 */
export function askForUsage(target: URL, body: Record<string, unknown> | undefined): Buffer | undefined {
  if (!body || body.stream !== true || !/\/completions\/?$/.test(target.pathname)) {
    return undefined;
  }

  const options = isRecord(body.stream_options) ? body.stream_options : {};

  return options.include_usage === true ? undefined : Buffer.from(JSON.stringify({ ...body, stream_options: { ...options, include_usage: true } }));
}
