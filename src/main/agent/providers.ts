import { randomBytes } from 'node:crypto'
import type { ModelEntry, ProviderId } from '../../shared/ipc'
import { effortRank } from '../../shared/ipc'

/** OpenAI-compatible endpoints of OpenCode's hosted gateways. */
export const OPENCODE_URL = { opencode: 'https://opencode.ai/inference/openai/v1', 'opencode-go': 'https://opencode.ai/inference/go/openai/v1' } as const

/** The gateways reject requests without `x-opencode-session: ses_…` (12 hex + 14 base62, like OpenCode's own ids). */
export function sessionHeader(): Record<string, string> {
  const b62 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'
  return { 'x-opencode-session': 'ses_' + randomBytes(6).toString('hex') + Array.from(randomBytes(14), (x) => b62[x % 62]).join('') }
}

export class ProviderError extends Error {
  constructor(
    message: string,
    readonly status?: number
  ) {
    super(message)
  }
  get rejected() {
    return this.status === 401 || this.status === 403
  }
}

const NOT_CHAT = /embed|whisper|tts|dall-e|moderation|image|audio|realtime|transcribe|davinci|babbage/i

/**
 * Asks a provider which models this key can use. Doubles as a check that the key works.
 * Variants (selectable reasoning effort etc.) come from the provider where it reports them:
 * the OpenCode gateways carry `capabilities.reasoning.effort`; every other provider lists
 * plain ids for now. A new source of variants is one more case in the switch.
 */
export async function listModels(provider: ProviderId, key: string | undefined, ollamaUrl: string, f: typeof fetch = fetch): Promise<Omit<ModelEntry, 'provider'>[]> {
  const get = async (url: string, headers: Record<string, string> = {}) => {
    let r: Response
    try {
      r = await f(url, { headers, signal: AbortSignal.timeout(10_000) })
    } catch {
      throw new ProviderError(`Could not reach ${new URL(url).host}.`)
    }
    if (!r.ok) throw new ProviderError(`${new URL(url).host} answered ${r.status}.`, r.status)
    return (await r.json()) as any
  }
  const bearer = { authorization: `Bearer ${key}` }
  let entries: Omit<ModelEntry, 'provider'>[]
  switch (provider) {
    case 'anthropic':
      entries = (await get('https://api.anthropic.com/v1/models?limit=100', { 'x-api-key': key!, 'anthropic-version': '2023-06-01' })).data.map((m: any) => ({ id: m.id }))
      break
    case 'openai':
      entries = (await get('https://api.openai.com/v1/models', bearer)).data.map((m: any) => ({ id: m.id })).filter((e: any) => !NOT_CHAT.test(e.id))
      break
    case 'google':
      entries = (await get('https://generativelanguage.googleapis.com/v1beta/models?pageSize=100', { 'x-goog-api-key': key! })).models
        .filter((m: any) => (m.supportedGenerationMethods ?? []).includes('generateContent'))
        .map((m: any) => ({ id: String(m.name).replace(/^models\//, '') }))
      break
    case 'openrouter':
      entries = (await get('https://openrouter.ai/api/v1/models', bearer)).data.map((m: any) => ({ id: m.id }))
      break
    case 'opencode':
    case 'opencode-go':
      entries = (await get(OPENCODE_URL[provider] + '/models', { ...bearer, ...sessionHeader() })).data.map((m: any) => ({
        id: m.id,
        variants: sortVariants(((m.capabilities ?? {}).reasoning ?? {}).effort)
      }))
      break
    case 'ollama':
      entries = (await get(ollamaUrl.replace(/\/+$/, '') + '/api/tags')).models.map((m: any) => ({ id: m.name }))
      break
  }
  return dedupe(entries)
}

/** Effort levels in canonical order; ids outside the effort table keep alphabetical fallback via dedupe. */
function sortVariants(variants: unknown): string[] | undefined {
  if (!Array.isArray(variants) || variants.length === 0) return undefined
  return variants.map(String).sort((a, b) => effortRank(a) - effortRank(b) || a.localeCompare(b))
}

/** First-seen wins; sorted by id (already effort-ordered where the provider gave an order). */
function dedupe(entries: Omit<ModelEntry, 'provider'>[]): Omit<ModelEntry, 'provider'>[] {
  const seen = new Set<string>()
  const out: Omit<ModelEntry, 'provider'>[] = []
  for (const e of entries) {
    if (!e.id || seen.has(e.id)) continue
    seen.add(e.id)
    out.push(e.variants?.length ? e : { id: e.id })
  }
  return out.sort((a, b) => a.id.localeCompare(b.id))
}

/**
 * fetch wrapper for the OpenCode gateways. Some models (e.g. Claude) sit behind a translator that rejects the optional
 * `name` field LangChain puts on tool messages ("cannot preserve named conversation participants"). Tool results are
 * matched by tool_call_id, so dropping `name` loses nothing.
 */
export const stripMessageNames: typeof fetch = (input, init) => {
  if (typeof init?.body === 'string') {
    try {
      const j = JSON.parse(init.body)
      if (Array.isArray(j.messages)) {
        for (const m of j.messages) delete m.name
        return fetch(input, { ...init, body: JSON.stringify(j) })
      }
    } catch {
      /* not JSON: send as is */
    }
  }
  return fetch(input, init)
}
