import type { Deps, Handlers } from './types';
import { requireDesktop } from './electron-ui';
import type { InstructionScope, Profile, InstructionsTarget } from '@mempengy/shared/ipc';
import { readProject, saveProject, draftPrompt, MAX_INSTRUCTIONS } from '../instructions';
import { copy } from '@mempengy/themes/active';

/** A suggestion for a chat's folder, written by the model in Settings. */
async function draftInstructions({ settings, agent }: Pick<Deps, 'settings' | 'agent'>, threadId: string, folder: string | null, scope: InstructionScope) {
  if (!folder) {
    throw new Error(copy.system.openFolderFirst);
  }

  const draft = await agent.complete(threadId, settings.activeModel, draftPrompt(folder, scope), 90_000);
  if (!draft) {
    throw new Error(copy.system.instructions.draftFailed);
  }

  return draft.slice(0, MAX_INSTRUCTIONS);
}

function saveProfile({ settings, isNameTaken }: Pick<Deps, 'settings' | 'isNameTaken'>, patch: Partial<Profile>) {
  const name = patch.personaName?.trim();
  // Only a new name is checked, so one that already clashes does not stop the rest of the profile from being saved.
  if (name && name !== settings.profile.personaName && isNameTaken(name)) {
    throw new Error(copy.system.settings.nameTaken(name));
  }

  return settings.setProfile(patch);
}

/** The `settings` channels. */
export const settingsHandlers = ({ settings, connections, providers, providerAuth, usage, agent, rootIfAny, isNameTaken, projects, threads }: Deps) => {
  /** What follows reads and writes the folder on this machine by itself. */
  const assertHere = (folder: string | null, workspaceId = '') => {
    if (folder && !projects.isHere(folder, workspaceId)) {
      throw new Error(copy.system.projects.notHere);
    }

    return folder;
  };

  const folderOfThread = async (threadId: string) => assertHere(await rootIfAny(threadId), threads.cached(threadId)?.workspaceId ?? '');
  const folderFor = async (target: InstructionsTarget) => {
    if (target?.kind === 'thread' && target.threadId) {
      return folderOfThread(target.threadId);
    }

    if (target?.kind === 'project' && target.projectId) {
      const project = await projects.getProject(target.projectId);

      return assertHere(project?.folderPath ?? null, project?.workspaceId);
    }

    throw new Error(copy.system.openFolderFirst);
  };

  return {
    'settings:get': () => settings.public(),
    'usage:daily': (_e, days) => usage.daily(days, { timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone }),
    'usage:chat': (_e, threadId) => usage.byModel(threadId),
    'settings:setKey': (_e, provider, key) => connections.connect(provider, key),
    'settings:connectOllama': (_e, url) => connections.connectOllama(url),
    'settings:clearKey': (_e, provider) => connections.disconnect(provider),
    'settings:update': (_e, patch) => settings.update(patch),
    'workspace:pick': async (e) => {
      const { BrowserWindow, dialog } = requireDesktop('Folder picker');
      const win = BrowserWindow.fromWebContents(e.sender);
      const opts = { title: copy.system.workspaceFolder, properties: ['openDirectory', 'createDirectory'] as ('openDirectory' | 'createDirectory')[] };
      const choice = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts);

      return choice.canceled || !choice.filePaths[0] ? settings.public() : settings.setWorkspace(choice.filePaths[0]);
    },
    'workspace:set': (_e, path) => settings.setWorkspace(path),
    'profile:set': (_e, patch) => saveProfile({ settings, isNameTaken }, patch),
    'settings:finishOnboarding': () => settings.finishOnboarding(),
    'settings:restartOnboarding': () => settings.restartOnboarding(),
    'instructions:setGlobal': (_e, text) => settings.setInstructions(text),
    'instructions:project': async (_e, target) => readProject(await folderFor(target)),
    'instructions:saveProject': async (_e, content, target) => {
      const folder = await folderFor(target);
      saveProject(folder, content);

      return readProject(folder);
    },
    'instructions:draft': async (_e, threadId, scope) => draftInstructions({ settings, agent }, threadId, await folderOfThread(threadId), scope),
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
  } satisfies Partial<Handlers>;
};
