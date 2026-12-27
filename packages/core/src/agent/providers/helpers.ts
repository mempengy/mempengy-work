import type { Modality, ModelEntry, ModelModalities } from '@mempengy/shared/ipc';
import { effortRank } from '@mempengy/shared/ipc';
import { seesImages } from '@mempengy/shared/vision';
import { contextLimit as familyContextLimit, DEFAULT_LIMIT } from '../context';
import { ProviderError, type ProviderModelEntry } from './types';
import { copy } from '@mempengy/themes/active';
import { formatModelRef } from '@mempengy/shared/model-ref';

const VALID_MODALITIES = new Set<Modality>(['text', 'image', 'audio', 'video', 'pdf']);

/** Performs a GET request returning JSON, wrapping network and HTTP errors as ProviderError. */
export async function fetchJson(url: string, headers: Record<string, string> = {}, fetchFn: typeof fetch = fetch, timeoutMs = 10_000): Promise<unknown> {
  let response: Response;
  try {
    response = await fetchFn(url, { headers, signal: AbortSignal.timeout(timeoutMs) });
  } catch {
    throw new ProviderError(copy.system.providers.unreachable(new URL(url).host));
  }

  if (!response.ok) {
    throw new ProviderError(copy.system.auth.answered(new URL(url).host, response.status), response.status);
  }

  try {
    return await response.json();
  } catch {
    throw new ProviderError(copy.system.providers.unreadable(new URL(url).host));
  }
}

/** Wraps fetch so every response's headers are observed without disturbing the response body/stream. */
export function createHeaderCapturingFetch(baseFetch: typeof fetch, onHeaders: (headers: Headers) => void): typeof fetch {
  return async (input, init) => {
    const response = await baseFetch(input, init);
    try {
      onHeaders(response.headers);
    } catch {
      /* header parsing must never break a model request */
    }

    return response;
  };
}

/** Effort levels in canonical order; ids outside the effort table keep alphabetical fallback. */
export function sortVariants(variants: unknown): string[] | undefined {
  if (!Array.isArray(variants) || variants.length === 0) {
    return undefined;
  }

  return variants.map(String).sort((first, second) => effortRank(first) - effortRank(second) || first.localeCompare(second));
}

interface ReportedModel {
  name?: unknown;
  display_name?: unknown;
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
    .map((value) => String(value).toLowerCase())
    // Some gateways list file types ("image/png", "video/mp4") instead of the plain kind.
    .map((value) => (value === 'file' || value === 'application/pdf' ? 'pdf' : value.replace(/^(image|audio|video)\/.*/, '$1')))
    .filter((value): value is Modality => VALID_MODALITIES.has(value as Modality));

  return list.length ? [...new Set(list)] : undefined;
}

function reportedModalities(model: ReportedModel): ModelModalities | undefined {
  const rawIn = model.architecture?.input_modalities ?? model.input_modalities ?? model.modalities?.input ?? model.capabilities?.input_modalities;
  const input = toModalities(rawIn);
  if (!input) {
    return undefined;
  }

  const output = toModalities(model.architecture?.output_modalities ?? model.output_modalities ?? model.modalities?.output);

  return output ? { input, output } : { input };
}

/** Extracts modalities and vision flag from the various shapes model list endpoints use. */
export function parseModelModalities(model: ReportedModel): { modalities?: ModelModalities; vision?: boolean } {
  const modalities = reportedModalities(model);
  if (modalities) {
    return { modalities, vision: modalities.input.includes('image') };
  }

  const flag = model.capabilities?.vision ?? model.capabilities?.input?.image;
  if (typeof flag === 'boolean') {
    return {
      modalities: { input: flag ? ['text', 'image'] : ['text'] },
      vision: flag
    };
  }

  return {};
}

/** Extracts context window size in tokens when reported by an endpoint. */
export function parseContextWindow(model: ReportedModel): number | undefined {
  const candidates = [
    model.context_length,
    model.top_provider?.context_length,
    model.context_window,
    model.max_context_length,
    model.max_input_tokens,
    model.limit?.context
  ];
  for (const candidate of candidates) {
    if (typeof candidate === 'number' && Number.isFinite(candidate) && candidate > 0) {
      return Math.round(candidate);
    }
  }

  return undefined;
}

type OpenAIModelRow = ReportedModel & { id?: unknown; capabilities?: { reasoning?: { effort?: unknown } } };

/** The display name an endpoint reports for a model, if it is one worth showing. */
export function parseModelName(model: ReportedModel): string | undefined {
  const reported = [model.display_name, model.name].find((candidate) => typeof candidate === 'string' && candidate.trim() !== '');

  return typeof reported === 'string' ? reported.trim() : undefined;
}

/** Parses an OpenAI-shaped model list ({ data: [...] } or a bare array). */
export function parseOpenAIModels(json: unknown): ProviderModelEntry[] {
  // oxlint-disable-next-line id-denylist -- `data` is a property name fixed by the API, schema or caller
  const envelope = (json as { data?: unknown } | null)?.data;
  const list = Array.isArray(envelope) ? envelope : json;
  const rows = (Array.isArray(list) ? list : []) as OpenAIModelRow[];

  return rows.map((model) => {
    const id = String(model.id ?? '');
    const variants = sortVariants(((model.capabilities ?? {}).reasoning ?? {}).effort);
    const { modalities, vision } = parseModelModalities(model);
    const contextWindow = parseContextWindow(model);
    const name = parseModelName(model);

    return {
      id,
      ...(name ? { name } : {}),
      ...(variants?.length ? { variants } : {}),
      ...(modalities ? { modalities } : {}),
      ...(vision !== undefined ? { vision } : {}),
      ...(contextWindow !== undefined ? { contextWindow } : {})
    };
  });
}

/** The first entry for a model, filled in with what a later one knows that it does not. */
function mergeEntry(kept: ProviderModelEntry, extra: ProviderModelEntry): ProviderModelEntry {
  return {
    ...kept,
    ...(!kept.name && extra.name ? { name: extra.name } : {}),
    ...(!kept.variants?.length && extra.variants?.length ? { variants: extra.variants } : {}),
    ...(!kept.modalities && extra.modalities ? { modalities: extra.modalities } : {}),
    ...(kept.vision === undefined && extra.vision !== undefined ? { vision: extra.vision } : {}),
    ...(kept.contextWindow === undefined && extra.contextWindow !== undefined ? { contextWindow: extra.contextWindow } : {})
  };
}

/** Only the fields that hold something. */
function withoutEmptyFields(entry: ProviderModelEntry): ProviderModelEntry {
  return {
    id: entry.id,
    ...(entry.name ? { name: entry.name } : {}),
    ...(entry.variants?.length ? { variants: entry.variants } : {}),
    ...(entry.modalities ? { modalities: entry.modalities } : {}),
    ...(entry.vision !== undefined ? { vision: entry.vision } : {}),
    ...(entry.contextWindow !== undefined ? { contextWindow: entry.contextWindow } : {})
  };
}

/** Deduplicates by id (merging richer metadata from duplicates) and sorts alphabetically. */
export function dedupeModels(entries: ProviderModelEntry[]): ProviderModelEntry[] {
  const byId = new Map<string, ProviderModelEntry>();
  for (const entry of entries) {
    if (!entry.id) {
      continue;
    }

    const kept = byId.get(entry.id);
    byId.set(entry.id, kept ? mergeEntry(kept, entry) : entry);
  }

  return [...byId.values()].map(withoutEmptyFields).sort((first, second) => first.id.localeCompare(second.id));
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

/** Milliseconds in a day, hour, minute, second and millisecond: the order of the groups in `DURATION`. */
const UNIT_MS = [86_400_000, 3_600_000, 60_000, 1_000, 1];
const DURATION = /^(?:(\d+(?:\.\d+)?)d)?(?:(\d+(?:\.\d+)?)h)?(?:(\d+(?:\.\d+)?)m(?!s))?(?:(\d+(?:\.\d+)?)s)?(?:(\d+(?:\.\d+)?)ms)?$/i;

/** A duration such as OpenAI's "6m0s", "1h2m3s" or "500ms", or nothing when the text is not one. */
function parseDuration(text: string): number | undefined {
  const parts = DURATION.exec(text)?.slice(1);
  if (!parts?.some(Boolean)) {
    return undefined;
  }

  return parts.reduce((total, part, i) => total + parseFloat(part ?? '0') * UNIT_MS[i], 0);
}

/** Parses an RFC 3339 timestamp, epoch seconds/ms, or duration string (e.g. "6m0s", "2h15m", "500ms") into epoch ms. */
export function parseResetTime(raw: unknown, now = Date.now()): number | undefined {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    return raw > 1e12 ? Math.round(raw) : Math.round(raw * 1000);
  }

  if (typeof raw !== 'string') {
    return undefined;
  }

  const trimmed = raw.trim();
  if (!trimmed) {
    return undefined;
  }

  const ms = parseDuration(trimmed);
  if (ms !== undefined) {
    return ms > 0 ? Math.round(now + ms) : undefined;
  }

  const parsed = Date.parse(trimmed);

  return Number.isFinite(parsed) ? parsed : undefined;
}
