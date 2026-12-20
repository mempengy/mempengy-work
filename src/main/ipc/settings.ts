import { BrowserWindow, dialog } from 'electron'
import type { Deps, Handlers } from './types'
import type { ModelEntry } from '../../shared/ipc'
import { ProviderError, listCustomModels, listModels } from '../agent/providers'
import { readProject, saveProject } from '../instructions'

/** The `settings` channels. */
export const settingsHandlers = ({ settings, memory }: Deps) =>
  ({
    'settings:get': () => settings.public(),
    // Connecting = the provider accepts the key. Its model list then becomes the picker's entries for that provider.
    'settings:setKey': async (_e, p, key) => {
      const k = key.trim()
      let entries: Omit<ModelEntry, 'provider'>[] = []
      let warn: string | undefined
      try {
        entries = await listModels(p, k, settings.ollamaUrl)
      } catch (err) {
        if (err instanceof ProviderError && err.rejected) throw new Error('The provider rejected this key.')
        warn = err instanceof Error ? err.message : String(err)
      }
      settings.setKey(p, k)
      settings.setProviderModels(p, entries)
      if (warn) throw new Error(`Key saved, but the model list could not be loaded (${warn}) Mempengy will try again next launch.`)
      return settings.public()
    },
    'settings:connectOllama': async (_e, url) => {
      const entries = await listModels('ollama', undefined, url).catch(() => {
        throw new Error(`Could not find Ollama at ${url}. Is it running?`)
      })
      settings.setOllamaUrl(url)
      return settings.setProviderModels('ollama', entries)
    },
    'settings:clearKey': (_e, p) => settings.clearKey(p),
    'settings:setSearchKey': (_e, p, key) => settings.setSearchKey(p, key),
    'settings:clearSearchKey': (_e, p) => settings.clearSearchKey(p),
    'settings:setSearch': (_e, patch) => settings.setSearch(patch),
    'settings:update': (_e, patch) => settings.update(patch),
    'workspace:pick': async (e) => {
      const win = BrowserWindow.fromWebContents(e.sender)
      const opts = { title: 'Choose a workspace folder', properties: ['openDirectory', 'createDirectory'] as ('openDirectory' | 'createDirectory')[] }
      const r = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
      return r.canceled || !r.filePaths[0] ? settings.public() : settings.setWorkspace(r.filePaths[0])
    },
    'workspace:set': (_e, path) => settings.setWorkspace(path),
    'memory:list': () => memory.list(),
    'memory:remove': (_e, id) => memory.remove(id),
    'memory:clear': () => memory.clear(),
    'profile:set': (_e, patch) => settings.setProfile(patch),
    'instructions:setGlobal': (_e, text) => settings.setInstructions(text),
    'instructions:project': () => readProject(settings.workspace),
    'instructions:saveProject': (_e, content) => {
      saveProject(settings.workspace, content)
      return readProject(settings.workspace)
    },
    'settings:setContextLimit': (_e, model, tokens) => settings.setContextLimit(model, tokens),
    'settings:setVariant': (_e, model, variant) => settings.setVariant(model, variant),
    'settings:selectModelVariant': (_e, model, variant, target) => settings.selectModelVariant(model, variant, target === 'code' ? 'code' : 'work'),
    'providers:addCustom': async (_e, name, baseUrl, key) => {
      const k = key.trim()
      const p = settings.addCustomProvider(name, baseUrl, k)
      let warn: string | undefined
      try {
        settings.setProviderModels(p.id, await listCustomModels(p.baseUrl, k))
      } catch (err) {
        warn = err instanceof Error ? err.message : String(err)
      }
      if (warn) throw new Error(`Provider saved, but the model list could not be loaded (${warn}) Mempengy will try again next launch.`)
      return settings.public()
    },
    'providers:removeCustom': (_e, id) => settings.removeCustomProvider(id)
  }) satisfies Partial<Handlers>
