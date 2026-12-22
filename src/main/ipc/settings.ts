import { BrowserWindow, desktopCapturer, dialog, shell, systemPreferences } from 'electron';
import type { Deps, Handlers } from './types';
import type { ComputerStatus } from '../../shared/ipc';
import { readProject, saveProject } from '../instructions';
import { copy } from '../../themes/active';

function computerStatus(): ComputerStatus {
  const supported = process.platform === 'darwin';

  return {
    supported,
    accessibility: supported && systemPreferences.isTrustedAccessibilityClient(false),
    screen: supported && systemPreferences.getMediaAccessStatus('screen') === 'granted'
  };
}

/** The `settings` channels. */
export const settingsHandlers = ({ settings, connections, providers, providerAuth, memory, usage }: Deps) =>
  ({
    'settings:get': () => settings.public(),
    'usage:daily': (_e, days) => usage.daily(days),
    'settings:setKey': (_e, provider, key) => connections.connect(provider, key),
    'settings:connectOllama': (_e, url) => connections.connectOllama(url),
    'settings:clearKey': (_e, provider) => connections.disconnect(provider),
    'settings:setSearchKey': (_e, provider, key) => settings.setSearchKey(provider, key),
    'settings:clearSearchKey': (_e, provider) => settings.clearSearchKey(provider),
    'settings:setSearch': (_e, patch) => settings.setSearch(patch),
    'settings:update': (_e, patch) => settings.update(patch),
    'computer:status': () => computerStatus(),
    'computer:openPermission': async (_e, which) => {
      if (process.platform !== 'darwin') {
        return computerStatus();
      }

      // Each of these puts Mempengy into the list in System Settings, where the user then switches it on.
      if (which === 'accessibility') {
        systemPreferences.isTrustedAccessibilityClient(true);
      } else {
        await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 1, height: 1 } }).catch(() => []);
      }

      await shell.openExternal(
        `x-apple.systempreferences:com.apple.preference.security?${which === 'accessibility' ? 'Privacy_Accessibility' : 'Privacy_ScreenCapture'}`
      );

      return computerStatus();
    },
    'workspace:pick': async (e) => {
      const win = BrowserWindow.fromWebContents(e.sender);
      const opts = { title: copy.system.workspaceFolder, properties: ['openDirectory', 'createDirectory'] as ('openDirectory' | 'createDirectory')[] };
      const choice = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts);

      return choice.canceled || !choice.filePaths[0] ? settings.public() : settings.setWorkspace(choice.filePaths[0]);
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
      saveProject(settings.workspace, content);

      return readProject(settings.workspace);
    },
    'settings:setContextLimit': (_e, model, tokens) => settings.setContextLimit(model, tokens),
    'settings:setVariant': (_e, model, variant) => settings.setVariant(model, variant),
    'settings:selectModelVariant': (_e, model, variant) => settings.selectModelVariant(model, variant),
    'providers:addCustom': (_e, name, baseUrl, key) => connections.addCustom(name, baseUrl, key),
    'providers:removeCustom': (_e, id) => connections.removeCustom(id),
    'providers:usage': async (_e, providerId, force) => {
      if (providerId) {
        const usage = await providers.getUsageLimits(providerId, { force });

        return usage ? { [providerId]: usage } : {};
      }

      return providers.getAllUsageLimits({ force });
    },
    'providers:startDeviceAuth': (_e, providerId) => providerAuth.startDeviceAuth(providerId),
    'providers:cancelDeviceAuth': (_e, providerId) => providerAuth.cancel(providerId),
    'providers:openAuthUrl': (_e, providerId) => providerAuth.openAuthUrl(providerId)
  }) satisfies Partial<Handlers>;
