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

import type { SettingsMutator } from '../provider-connections';

async function saveProfile(
  { settings, isNameTaken, mutateSettings }: Pick<Deps, 'settings' | 'isNameTaken'> & { mutateSettings: SettingsMutator },
  patch: Partial<Profile>
) {
  const name = patch.personaName?.trim();
  // Only a new name is checked, so one that already clashes does not stop the rest of the profile from being saved.
  if (name && name !== settings.profile.personaName && (await isNameTaken(name))) {
    throw new Error(copy.system.settings.nameTaken(name));
  }

  return mutateSettings((current) => current.setProfile(patch));
}

/** The `settings` channels that need the user's settings, keys and records only. */
export const settingsDataHandlers = ({
  settings,
  mutateSettings = (work) => work(settings),
  connections,
  providers,
  providerAuth,
  usage,
  isNameTaken
}: Pick<Deps, 'settings' | 'connections' | 'providers' | 'providerAuth' | 'usage' | 'isNameTaken'> & { mutateSettings?: SettingsMutator }) => {
  return {
    'settings:get': () => settings.public(),
    'usage:daily': (_e, days) => usage.daily(days, { timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone }),
    'usage:chat': (_e, threadId) => usage.byModel(threadId),
    'settings:setKey': (_e, provider, key) => connections.connect(provider, key),
    'settings:connectOllama': (_e, url) => connections.connectOllama(url),
    'settings:clearKey': (_e, provider) => connections.disconnect(provider),
    'settings:update': (_e, patch) => mutateSettings((current) => current.update(patch)),
    'profile:set': (_e, patch) => saveProfile({ settings, isNameTaken, mutateSettings }, patch),
    'settings:finishOnboarding': () => mutateSettings((current) => current.finishOnboarding()),
    'settings:restartOnboarding': () => mutateSettings((current) => current.restartOnboarding()),
    'instructions:setGlobal': (_e, text) => mutateSettings((current) => current.setInstructions(text)),
    'settings:setContextLimit': (_e, model, tokens) => mutateSettings((current) => current.setContextLimit(model, tokens)),
    'settings:setVariant': (_e, model, variant) => mutateSettings((current) => current.setVariant(model, variant)),
    'settings:selectModelVariant': (_e, model, variant) => mutateSettings((current) => current.selectModelVariant(model, variant)),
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
    'providers:cancelDeviceAuth': (_e, providerId) => providerAuth.cancel(providerId)
  } satisfies Partial<Handlers>;
};

/** The instruction files of a chat's or project's folder, and a suggestion for one written by the model. */
export const settingsWorkingHandlers = ({
  settings,
  agent,
  rootIfAny,
  projects,
  threads
}: Pick<Deps, 'settings' | 'agent' | 'rootIfAny' | 'projects' | 'threads'>) => {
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
    'instructions:project': async (_e, target) => readProject(await folderFor(target)),
    'instructions:saveProject': async (_e, content, target) => {
      const folder = await folderFor(target);
      saveProject(folder, content);

      return readProject(folder);
    },
    'instructions:draft': async (_e, threadId, scope) => draftInstructions({ settings, agent }, threadId, await folderOfThread(threadId), scope)
  } satisfies Partial<Handlers>;
};

/** The `settings` channels that are about this computer. */
export const settingsDesktopHandlers = ({ settings, providerAuth }: Pick<Deps, 'settings' | 'providerAuth'>) =>
  ({
    'workspace:pick': async (e) => {
      const { BrowserWindow, dialog } = requireDesktop('Folder picker');
      const win = BrowserWindow.fromWebContents(e.sender);
      const opts = { title: copy.system.workspaceFolder, properties: ['openDirectory', 'createDirectory'] as ('openDirectory' | 'createDirectory')[] };
      const choice = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts);

      return choice.canceled || !choice.filePaths[0] ? settings.public() : settings.setWorkspace(choice.filePaths[0]);
    },
    'workspace:set': (_e, path) => settings.setWorkspace(path),
    'providers:openAuthUrl': (_e, providerId) => providerAuth.openAuthUrl(providerId)
  }) satisfies Partial<Handlers>;
