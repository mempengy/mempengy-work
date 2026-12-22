import { BrowserWindow, desktopCapturer, dialog, shell, systemPreferences } from 'electron'
import type { Deps, Handlers } from './types'
import type { ComputerStatus, ModelEntry } from '../../shared/ipc'
import { ProviderError } from '../agent/providers'
import { readProject, saveProject } from '../instructions'
import { theme } from '../../themes/active'

function computerStatus(): ComputerStatus {
  const supported = process.platform === 'darwin'
  return { supported, accessibility: supported && systemPreferences.isTrustedAccessibilityClient(false), screen: supported && systemPreferences.getMediaAccessStatus('screen') === 'granted' }
}

/** The `settings` channels. */
export const settingsHandlers = ({ settings, providers, providerAuth, memory, usage }: Deps) =>
  ({
    'settings:get': () => settings.public(),
    'usage:daily': (_e, days) => usage.daily(days),
    // Connecting = the provider accepts the key. Its model list then becomes the picker's entries for that provider.
    'settings:setKey': async (_e, p, key) => {
      const k = key.trim()
      let entries: Omit<ModelEntry, 'provider'>[] = []
      let warn: string | undefined
      try {
        entries = await providers.listModels(p, { apiKey: k })
      } catch (err) {
        if (err instanceof ProviderError && err.rejected) throw new Error('The provider rejected this key.')
        warn = err instanceof Error ? err.message : String(err)
      }
      settings.setKey(p, k)
      providers.clearUsageCache(p)
      settings.setProviderModels(p, entries)
      if (!warn) void providers.getUsageLimits(p, { force: true })
      if (warn) throw new Error(`Key saved, but the model list could not be loaded (${warn}) ${theme.brand.shortName} will try again next launch.`)
      return settings.public()
    },
    'settings:connectOllama': async (_e, url) => {
      const entries = await providers.listModels('ollama', { baseUrl: url }).catch(() => {
        throw new Error(`Could not find Ollama at ${url}. Is it running?`)
      })
      settings.setOllamaUrl(url)
      return settings.setProviderModels('ollama', entries)
    },
    'settings:clearKey': (_e, p) => {
      providerAuth.cancel(p)
      providers.clearUsageCache(p)
      return settings.clearKey(p)
    },
    'settings:setSearchKey': (_e, p, key) => settings.setSearchKey(p, key),
    'settings:clearSearchKey': (_e, p) => settings.clearSearchKey(p),
    'settings:setSearch': (_e, patch) => settings.setSearch(patch),
    'settings:update': (_e, patch) => settings.update(patch),
    'computer:status': () => computerStatus(),
    'computer:openPermission': async (_e, which) => {
      if (process.platform !== 'darwin') return computerStatus()
      // Each of these puts Mempengy into the list in System Settings, where the user then switches it on.
      if (which === 'accessibility') systemPreferences.isTrustedAccessibilityClient(true)
      else await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 1, height: 1 } }).catch(() => [])
      await shell.openExternal(`x-apple.systempreferences:com.apple.preference.security?${which === 'accessibility' ? 'Privacy_Accessibility' : 'Privacy_ScreenCapture'}`)
      return computerStatus()
    },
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
    'settings:finishOnboarding': () => settings.finishOnboarding(),
    'settings:restartOnboarding': () => settings.restartOnboarding(),
    'instructions:setGlobal': (_e, text) => settings.setInstructions(text),
    'instructions:project': () => readProject(settings.workspace),
    'instructions:saveProject': (_e, content) => {
      saveProject(settings.workspace, content)
      return readProject(settings.workspace)
    },
    'settings:setContextLimit': (_e, model, tokens) => settings.setContextLimit(model, tokens),
    'settings:setVariant': (_e, model, variant) => settings.setVariant(model, variant),
    'settings:selectModelVariant': (_e, model, variant) => settings.selectModelVariant(model, variant),
    'providers:addCustom': async (_e, name, baseUrl, key) => {
      const k = key.trim()
      const p = settings.addCustomProvider(name, baseUrl, k)
      let warn: string | undefined
      try {
        settings.setProviderModels(p.id, await providers.listModels(p.id, { apiKey: k, baseUrl: p.baseUrl }))
      } catch (err) {
        warn = err instanceof Error ? err.message : String(err)
      }
      if (warn) throw new Error(`Provider saved, but the model list could not be loaded (${warn}) ${theme.brand.shortName} will try again next launch.`)
      return settings.public()
    },
    'providers:removeCustom': (_e, id) => {
      providers.clearUsageCache(id)
      return settings.removeCustomProvider(id)
    },
    'providers:usage': async (_e, providerId, force) => {
      if (providerId) {
        const usage = await providers.getUsageLimits(providerId, { force })
        return usage ? { [providerId]: usage } : {}
      }
      return providers.getAllUsageLimits({ force })
    },
    'providers:startDeviceAuth': (_e, providerId) => providerAuth.startDeviceAuth(providerId),
    'providers:cancelDeviceAuth': (_e, providerId) => providerAuth.cancel(providerId),
    'providers:openAuthUrl': (_e, providerId) => providerAuth.openAuthUrl(providerId)
  }) satisfies Partial<Handlers>
