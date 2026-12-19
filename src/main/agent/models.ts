import { initChatModel } from 'langchain/chat_models/universal'
import type { ProviderId } from '../../shared/ipc'
import type { Settings } from '../settings'
import { OPENCODE_URL, sessionHeader, stripMessageNames } from './providers'

/**
 * Turns a variant id into the model kwargs that request it. One entry per provider that
 * supports variants; providers without one ignore variants. New provider support = one case.
 */
export function applyVariant(provider: ProviderId, variant: string, kw: Record<string, unknown>) {
  if (!variant) return kw
  switch (provider) {
    case 'openai':
    case 'openrouter':
    case 'opencode':
    case 'opencode-go':
      kw.reasoningEffort = variant // OpenAI-compatible wire: reasoning_effort; gateway ids like "xhigh"/"max" pass through
      break
  }
  return kw
}

/** Turns "provider:model" plus stored credentials, and the chosen variant, into a LangChain chat model. */
export async function resolveModel(id: string, s: Settings) {
  const i = id.indexOf(':')
  const provider = id.slice(0, i) as ProviderId
  const model = id.slice(i + 1)
  const need = () => {
    const k = s.getKey(provider)
    if (!k) throw new Error(`No API key saved for ${provider}. Add one in Settings.`)
    return k
  }
  const v = applyVariant(provider, s.variantOf(id), {})
  switch (provider) {
    case 'anthropic':
      return initChatModel(model, { modelProvider: 'anthropic', apiKey: need(), ...v })
    case 'openai':
      return initChatModel(model, { modelProvider: 'openai', apiKey: need(), ...v })
    case 'google':
      return initChatModel(model, { modelProvider: 'google-genai', apiKey: need(), ...v })
    case 'openrouter':
      return initChatModel(model, { modelProvider: 'openai', apiKey: need(), configuration: { baseURL: 'https://openrouter.ai/api/v1' }, ...v })
    case 'ollama':
      return initChatModel(model, { modelProvider: 'ollama', baseUrl: s.ollamaUrl, ...v })
    case 'opencode':
    case 'opencode-go':
      // OpenAI-compatible gateways; each model gets its own routing header.
      return initChatModel(model, { modelProvider: 'openai', apiKey: need(), configuration: { baseURL: OPENCODE_URL[provider], defaultHeaders: sessionHeader(), fetch: stripMessageNames }, ...v })
    default:
      throw new Error(`Unknown provider in model id "${id}"`)
  }
}
