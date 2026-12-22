/** The app's settings, as the main process last sent them. */
import { signal } from '@preact/signals'
import type { IpcInvoke, ModelEntry, PublicSettings } from '../../../shared/ipc'
import { DEFAULT_PERSONA } from '../../../shared/ipc'
import { api } from '../api'
import { guarded } from './notice'

export const settings = signal<PublicSettings | null>(null)

/** What the assistant is called: the persona name from Settings. Use it wherever the UI speaks of the agent; "Mempengy" is the app. */
export const personaName = () => settings.value?.profile.personaName || DEFAULT_PERSONA
export const settingsOpen = signal(false)
export const settingsTab = signal<'providers' | 'models' | 'usage' | 'plugins' | 'connectors' | 'skills' | 'memory' | 'profile' | 'instructions' | 'features' | 'huddle' | 'computer' | 'data' | 'advanced' | `contrib:${string}`>('providers')

/** Brings the welcome dialog back over wherever the user is. */
export async function restartOnboarding() {
  const r = await guarded(api.settings.restartOnboarding())
  if (!r) return
  settingsOpen.value = false
  settings.value = r
}

export const updateSettings = async (patch: Parameters<IpcInvoke['settings:update']>[0]) => void (settings.value = (await guarded(api.settings.update(patch))) ?? settings.value)

export const setVariant = async (model: string, variant: string) => void (settings.value = (await guarded(api.settings.setVariant(model, variant))) ?? settings.value)

export const selectModelVariant = async (model: string, variant: string) => void (settings.value = (await guarded(api.settings.selectModelVariant(model, variant))) ?? settings.value)

export const pickWorkspace = async () => void (settings.value = (await guarded(api.workspace.pick())) ?? settings.value)

export const setWorkspace = async (path: string) => void (settings.value = (await guarded(api.workspace.set(path))) ?? settings.value)

export const modelKey = (m: ModelEntry) => `${m.provider}:${m.id}`

export const providerLabel = (id: string) =>
  settings.value?.customProviders.find((c) => c.id === id)?.name ??
  settings.value?.providers.find((p) => p.id === id)?.label ??
  id
