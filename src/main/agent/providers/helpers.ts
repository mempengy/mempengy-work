import type { Modality, ModelEntry, ModelModalities } from '../../../shared/ipc';
import { effortRank } from '../../../shared/ipc';
import { seesImages } from '../../../shared/vision';
import { contextLimit as familyContextLimit, DEFAULT_LIMIT } from '../context';
import { ProviderError, type ProviderModelEntry } from './types';
import { copy } from '../../../themes/active';
import { formatModelRef } from '../../../shared/model-ref';

const VALID_MODALITIES = new Set<Modality>(['text', 'image', 'audio', 'video', 'pdf']);

/** Performs a GET request returning JSON, wrapping network and HTTP errors as ProviderError. */
export async function fetchJson(url: string, headers: Record<string, string> = {}, f: typeof fetch = fetch, timeoutMs = 10_000): Promise<unknown> {
  let r: Response;
  try {
    r = await f(url, { headers, signal: AbortSignal.timeout(timeoutMs) });
  } catch {
    throw new ProviderError(copy.system.providers.unreachable(new URL(url).host));
  }

  if (!r.ok) {
    throw new ProviderError(copy.system.auth.answered(new URL(url).host, r.status), r.status);
  }

  try {
    return await r.json();
  } catch {
    throw new ProviderError(copy.system.providers.unreadable(new URL(url).host));
  }
}

/** Wraps fetch so every response's headers are observed without disturbing the response body/stream. */
export function createHeaderCapturingFetch(baseFetch: typeof fetch, onHeaders: (headers: Headers) => void): typeof fetch {
  return async (input, init) => {
    const res = await baseFetch(input, init);
    try {
      onHeaders(res.headers);
    } catch {
      /* header parsing must never break a model request */
    }

    return res;
  };
}

/** Effort levels in canonical order; ids outside the effort table keep alphabetical fallback. */
export function sortVariants(variants: unknown): string[] | undefined {
  if (!Array.isArray(variants) || variants.length === 0) {
    return undefined;
  }

  return variants.map(String).sort((a, b) => effortRank(a) - effortRank(b) || a.localeCompare(b));
}

interface ReportedModel {
  architecture?: { input_modalities?: unknown; output_modalities?: unknown };
  input_modalities?: unknown;
  output_modalities?: unknown;
  modalities?: { input?: unknown; output?: unknown };
  capabilities?: { input_modalities?: unknown; vision?: unknown; input?: { image?: unknown } };
  context_length?: unknown;
  context_window?: unknown;
  max_context_length?: unknown;
  max_input_tokens?: unknown;
  top_provider?: { context_length?: unknown };
  limit?: { context?: unknown };
}

function toModalities(raw: unknown): Modality[] | undefined {
  if (!Array.isArray(raw)) {
    return undefined;
  }

  const list = raw
    .map((x) => String(x).toLowerCase())
    // Some gateways list file types ("image/png", "video/mp4") instead of the plain kind.
    .map((x) => (x === 'file' || x === 'application/pdf' ? 'pdf' : x.replace(/^(image|audio|video)\/.*/, '$1')))
    .filter((x): x is Modality => VALID_MODALITIES.has(x as Modality));

  return list.length ? [...new Set(list)] : undefined;
}

/** Extracts modalities and vision flag from the various shapes model list endpoints use. */
export function parseModelModalities(m: ReportedModel): { modalities?: ModelModalities; vision?: boolean } {
  const rawIn = m.architecture?.input_modalities ?? m.input_modalities ?? m.modalities?.input ?? m.capabilities?.input_modalities;
  const rawOut = m.architecture?.output_modalities ?? m.output_modalities ?? m.modalities?.output;
  const input = toModalities(rawIn);
  const output = toModalities(rawOut);
  if (input) {
    return {
      modalities: output ? { input, output } : { input },
      vision: input.includes('image')
    };
  }

  const flag = m.capabilities?.vision ?? m.capabilities?.input?.image;
  if (typeof flag === 'boolean') {
    return {
      modalities: { input: flag ? ['text', 'image'] : ['text'] },
      vision: flag
    };
  }

  return {};
}

/** Extracts context window size in tokens when reported by an endpoint. */
export function parseContextWindow(m: ReportedModel): number | undefined {
  const candidates = [m.context_length, m.top_provider?.context_length, m.context_window, m.max_context_length, m.max_input_tokens, m.limit?.context];
  for (const n of candidates) {
    if (typeof n === 'number' && Number.isFinite(n) && n > 0) {
      return Math.round(n);
    }
  }

  return undefined;
}

type OpenAIModelRow = ReportedModel & { id?: unknown; capabilities?: { reasoning?: { effort?: unknown } } };

/** Parses an OpenAI-shaped model list ({ data: [...] } or a bare array). */
export function parseOpenAIModels(json: unknown): ProviderModelEntry[] {
  const data = (json as { data?: unknown } | null)?.data;
  const rows = (Array.isArray(data) ? data : Array.isArray(json) ? json : []) as OpenAIModelRow[];

  return rows.map((m) => {
    const id = String(m.id ?? '');
    const variants = sortVariants(((m.capabilities ?? {}).reasoning ?? {}).effort);
    const { modalities, vision } = parseModelModalities(m);
    const contextWindow = parseContextWindow(m);

    return {
      id,
      ...(variants?.length ? { variants } : {}),
      ...(modalities ? { modalities } : {}),
      ...(vision !== undefined ? { vision } : {}),
      ...(contextWindow !== undefined ? { contextWindow } : {})
    };
  });
}

/** Deduplicates by id (merging richer metadata from duplicates) and sorts alphabetically. */
export function dedupeModels(entries: ProviderModelEntry[]): ProviderModelEntry[] {
  const byId = new Map<string, ProviderModelEntry>();
  for (const e of entries) {
    if (!e.id) {
      continue;
    }

    const kept = byId.get(e.id);
    byId.set(
      e.id,
      kept
        ? {
            ...kept,
            ...(kept.variants?.length ? {} : e.variants?.length ? { variants: e.variants } : {}),
            ...(kept.modalities ? {} : e.modalities ? { modalities: e.modalities } : {}),
            ...(kept.vision === undefined && e.vision !== undefined ? { vision: e.vision } : {}),
            ...(kept.contextWindow === undefined && e.contextWindow !== undefined ? { contextWindow: e.contextWindow } : {})
          }
        : e
    );
  }

  const out: ProviderModelEntry[] = [];
  for (const e of byId.values()) {
    out.push({
      id: e.id,
      ...(e.variants?.length ? { variants: e.variants } : {}),
      ...(e.modalities ? { modalities: e.modalities } : {}),
      ...(e.vision !== undefined ? { vision: e.vision } : {}),
      ...(e.contextWindow !== undefined ? { contextWindow: e.contextWindow } : {})
    });
  }

  return out.sort((a, b) => a.id.localeCompare(b.id));
}

/** Default modality check: uses reported modalities/vision first, falling back to name heuristics for images. */
export function defaultSupportsModality(model: ModelEntry | undefined, modelId: string, modality: Modality, providerId: string): boolean {
  if (modality === 'text') {
    return true;
  }

  if (model?.modalities?.input) {
    return model.modalities.input.includes(modality);
  }

  if (modality === 'image') {
    return seesImages(formatModelRef({ provider: providerId, id: modelId }), model?.vision);
  }

  return false;
}

/** Default context window: uses provider-reported size first, falling back to known model family sizes or fallbackLimit. */
export function defaultContextWindow(model: ModelEntry | undefined, modelId: string, providerId: string, fallbackLimit = DEFAULT_LIMIT): number {
  if (model?.contextWindow && model.contextWindow > 0) {
    return model.contextWindow;
  }

  const byFamily = familyContextLimit(formatModelRef({ provider: providerId, id: modelId }));

  return byFamily !== DEFAULT_LIMIT ? byFamily : fallbackLimit;
}

export function clampPercent(value: number): number {
  if (!Number.isFinite(value)) {
    return 0;
  }

  return Math.max(0, Math.min(100, Math.round(value * 10) / 10));
}

/** Parses an RFC 3339 timestamp, epoch seconds/ms, or duration string (e.g. "6m0s", "2h15m", "500ms") into epoch ms. */
export function parseResetTime(raw: unknown, now = Date.now()): number | undefined {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    return raw > 1e12 ? Math.round(raw) : Math.round(raw * 1000);
  }

  if (typeof raw !== 'string') {
    return undefined;
  }

  const s = raw.trim();
  if (!s) {
    return undefined;
  }

  // Duration format (e.g. OpenAI "6m0s", "1h2m3s", "500ms")
  const dur = /^(?:(\d+(?:\.\d+)?)d)?(?:(\d+(?:\.\d+)?)h)?(?:(\d+(?:\.\d+)?)m(?!s))?(?:(\d+(?:\.\d+)?)s)?(?:(\d+(?:\.\d+)?)ms)?$/i.exec(s);
  if (dur && (dur[1] || dur[2] || dur[3] || dur[4] || dur[5])) {
    const ms =
      parseFloat(dur[1] ?? '0') * 86_400_000 +
      parseFloat(dur[2] ?? '0') * 3_600_000 +
      parseFloat(dur[3] ?? '0') * 60_000 +
      parseFloat(dur[4] ?? '0') * 1_000 +
      parseFloat(dur[5] ?? '0');

    return ms > 0 ? Math.round(now + ms) : undefined;
  }

  const parsed = Date.parse(s);

  return Number.isFinite(parsed) ? parsed : undefined;
}
