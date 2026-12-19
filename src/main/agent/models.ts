import { initChatModel } from 'langchain/chat_models/universal'
import type { ProviderId } from '../../shared/ipc'
import type { Settings } from '../settings'
import { OPENCODE_URL, sessionHeader, stripMessageNames } from './providers'

/** Turns "provider:model" plus stored credentials into a LangChain chat model. */
export async function resolveModel(id: string, s: Settings) {
  const i = id.indexOf(':')
  const provider = id.slice(0, i) as ProviderId
  const model = id.slice(i + 1)
  const need = () => {
    const k = s.getKey(provider)
    if (!k) throw new Error(`No API key saved for ${provider}. Add one in Settings.`)
    return k
  }
  switch (provider) {
    case 'anthropic':
      return initChatModel(model, { modelProvider: 'anthropic', apiKey: need() })
    case 'openai':
      return initChatModel(model, { modelProvider: 'openai', apiKey: need() })
    case 'google':
      return initChatModel(model, { modelProvider: 'google-genai', apiKey: need() })
    case 'openrouter':
      return initChatModel(model, { modelProvider: 'openai', apiKey: need(), configuration: { baseURL: 'https://openrouter.ai/api/v1' } })
    case 'ollama':
      return initChatModel(model, { modelProvider: 'ollama', baseUrl: s.ollamaUrl })
    case 'opencode':
    case 'opencode-go':
      // OpenAI-compatible gateways; each model gets its own routing header.
      return initChatModel(model, { modelProvider: 'openai', apiKey: need(), configuration: { baseURL: OPENCODE_URL[provider], defaultHeaders: sessionHeader(), fetch: stripMessageNames } })
    default:
      throw new Error(`Unknown provider in model id "${id}"`)
  }
}
