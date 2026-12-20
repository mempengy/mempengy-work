import { initChatModel } from 'langchain/chat_models/universal'
import type { Settings } from '../settings'
import { OPENCODE_URL, sessionHeader, stripMessageNames } from './providers'

/**
 * Turns a variant id into the model kwargs that request it. Covers the providers that support
 * variants; providers without one ignore variants. New provider support = one more check here.
 */
export function applyVariant(provider: string, variant: string, kw: Record<string, unknown>) {
  if (!variant) return kw
  if (provider === 'openai' || provider === 'openrouter' || provider === 'opencode' || provider === 'opencode-go' || provider.startsWith('custom-'))
    kw.reasoningEffort = variant // OpenAI-compatible wire: reasoning_effort; gateway ids like "xhigh"/"max" pass through
  return kw
}

/** Turns "provider:model" plus stored credentials, and the chosen variant, into a LangChain chat model. */
export async function resolveModel(id: string, s: Settings, variant: string = s.variantOf(id)) {
  const i = id.indexOf(':')
  const provider = id.slice(0, i)
  const model = id.slice(i + 1)
  const need = () => {
    const k = s.getKey(provider)
    if (!k) throw new Error(`No API key saved for ${provider}. Add one in Settings.`)
    return k
  }
  const v = applyVariant(provider, variant, {})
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
      if (provider.startsWith('custom-')) {
        const c = s.customProvider(provider)
        if (!c) throw new Error(`Unknown provider in model id "${id}"`)
        return initChatModel(model, { modelProvider: 'openai', apiKey: need(), configuration: { baseURL: c.baseUrl }, ...v })
      }
      throw new Error(`Unknown provider in model id "${id}"`)
  }
}
