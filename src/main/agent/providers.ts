import { randomBytes } from 'node:crypto'
import type { ModelEntry } from '../../shared/ipc'
import { effortRank } from '../../shared/ipc'
import type { Settings } from '../settings'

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
 * the OpenCode gateways and custom OpenAI-compatible endpoints carry `capabilities.reasoning.effort`;
 * every other provider lists plain ids for now. A new source of variants is one more case in the switch.
 */
export async function listModels(provider: string, key: string | undefined, ollamaUrl: string, f: typeof fetch = fetch): Promise<Omit<ModelEntry, 'provider'>[]> {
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
      entries = (await get('https://openrouter.ai/api/v1/models', bearer)).data.map((m: any) => ({ id: m.id, ...reportedVision(m) }))
      break
    case 'opencode':
    case 'opencode-go':
      entries = parseOpenAIModels(await get(OPENCODE_URL[provider] + '/models', { ...bearer, ...sessionHeader() }))
      break
    case 'ollama':
      entries = await ollamaModels(ollamaUrl.replace(/\/+$/, ''), await get(ollamaUrl.replace(/\/+$/, '') + '/api/tags'), f)
      break
    default:
      throw new ProviderError(`Unknown provider "${provider}".`)
  }
  return dedupe(entries)
}

/** Model list of a user-added OpenAI-compatible endpoint: GET {baseUrl}/models with the key as bearer. */
export async function listCustomModels(baseUrl: string, key: string | undefined, f: typeof fetch = fetch): Promise<Omit<ModelEntry, 'provider'>[]> {
  const url = baseUrl.replace(/\/+$/, '') + '/models'
  let r: Response
  try {
    r = await f(url, { headers: { authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(10_000) })
  } catch {
    throw new ProviderError(`Could not reach ${new URL(url).host}.`)
  }
  if (!r.ok) throw new ProviderError(`${new URL(url).host} answered ${r.status}.`, r.status)
  let json: any
  try {
    json = await r.json()
  } catch {
    throw new ProviderError(`${new URL(url).host} sent an unreadable model list.`)
  }
  return dedupe(parseOpenAIModels(json))
}

/** Parses an OpenAI-shaped model list ({data:[…]} or a bare array), taking effort variants where offered. */
function parseOpenAIModels(json: any): Omit<ModelEntry, 'provider'>[] {
  const rows = Array.isArray(json?.data) ? json.data : Array.isArray(json) ? json : []
  return rows.map((m: any) => ({ id: String(m.id ?? ''), variants: sortVariants(((m.capabilities ?? {}).reasoning ?? {}).effort), ...reportedVision(m) }))
}

interface ReportedModel {
  architecture?: { input_modalities?: unknown }
  input_modalities?: unknown
  modalities?: { input?: unknown }
  capabilities?: { input_modalities?: unknown; vision?: unknown; input?: { image?: unknown } }
}

/** What a model entry says about taking pictures, in the shapes endpoints use; empty when it says nothing. */
function reportedVision(m: ReportedModel): { vision?: boolean } {
  const inputs = m.architecture?.input_modalities ?? m.input_modalities ?? m.modalities?.input ?? m.capabilities?.input_modalities
  if (Array.isArray(inputs)) return { vision: inputs.includes('image') }
  const flag = m.capabilities?.vision ?? m.capabilities?.input?.image
  return typeof flag === 'boolean' ? { vision: flag } : {}
}

/** Ollama lists only names; what each model can do is asked one by one, and left unknown when that fails. */
async function ollamaModels(base: string, tags: { models: { name: string }[] }, f: typeof fetch): Promise<Omit<ModelEntry, 'provider'>[]> {
  return Promise.all(
    tags.models.map(async (m) => {
      try {
        const r = await f(`${base}/api/show`, { method: 'POST', body: JSON.stringify({ model: m.name }), signal: AbortSignal.timeout(5_000) })
        const capabilities = r.ok ? ((await r.json()) as { capabilities?: unknown }).capabilities : undefined
        return { id: m.name, ...(Array.isArray(capabilities) ? { vision: capabilities.includes('vision') } : {}) }
      } catch {
        return { id: m.name }
      }
    })
  )
}

/**
 * Re-fetches every connected provider's model list (app load). A provider that cannot be reached,
 * or that answers with nothing, keeps its stored list — Mempengy must never lose models just for
 * being offline. Returns true when at least one list changed.
 */
export async function refreshStoredModels(settings: Settings, f: typeof fetch = fetch): Promise<boolean> {
  let changed = false
  for (const p of settings.connectedProviders()) {
    try {
      const custom = settings.customProvider(p)
      const entries = custom ? await listCustomModels(custom.baseUrl, settings.getKey(p), f) : await listModels(p, settings.getKey(p), settings.ollamaUrl, f)
      if (entries.length) {
        settings.setProviderModels(p, entries)
        changed = true
      }
    } catch {
      /* unreachable or rejected: keep the stored list */
    }
  }
  return changed
}

/** Effort levels in canonical order; ids outside the effort table keep alphabetical fallback via dedupe. */
function sortVariants(variants: unknown): string[] | undefined {
  if (!Array.isArray(variants) || variants.length === 0) return undefined
  return variants.map(String).sort((a, b) => effortRank(a) - effortRank(b) || a.localeCompare(b))
}

/** First-seen wins, but a duplicate that carries variants fills them in when the kept one has none. Sorted by id. */
function dedupe(entries: Omit<ModelEntry, 'provider'>[]): Omit<ModelEntry, 'provider'>[] {
  const byId = new Map<string, Omit<ModelEntry, 'provider'>>()
  for (const e of entries) {
    if (!e.id) continue
    const kept = byId.get(e.id)
    byId.set(e.id, kept ? { ...kept, ...(kept.variants?.length ? {} : { variants: e.variants }), ...(kept.vision === undefined && e.vision !== undefined ? { vision: e.vision } : {}) } : e)
  }
  const out: Omit<ModelEntry, 'provider'>[] = []
  for (const e of byId.values()) out.push({ id: e.id, ...(e.variants?.length ? { variants: e.variants } : {}), ...(e.vision !== undefined ? { vision: e.vision } : {}) })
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
