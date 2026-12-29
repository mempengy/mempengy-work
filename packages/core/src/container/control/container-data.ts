// `ContainerData`: what only containers ask, carried out for the user whose container asks. Its table is `../operations.ts`.
import { isRecord } from '@mempengy/shared/guards';
import type { ModelProvider } from '../../agent/providers/types';
import type { ProjectData } from '../../data/types';
import { isRemoteGitUrl, withoutRemoteSignIn } from '../../git-remote';
import { readJson } from '../../json-file';
import { currentOwnerId } from '../../ownership';
import type { Cipher } from '../../settings';
import type { ContainerData, ContainerGitCredential } from '../protocol';
import type { UserArchives } from './archives';
import { DOCUMENTS_DIR, type UserDocuments } from './documents';
import type { SavedWorkStore } from './saved-work';
import { containerConnectors, containerProviders, containerSettings, openSettings } from './user-settings';

const PLUGINS_DOCUMENT = `${DOCUMENTS_DIR}/plugins.json`;

export interface ContainerDataParts {
  documents: UserDocuments;
  archives: UserArchives;
  savedWork: SavedWorkStore;
  projects: ProjectData;
  cipher: Cipher;
  /** The providers that features contribute. */
  providers: readonly ModelProvider[];
  /** The hosts git in the user's container is pointed at. */
  gitHosts: (ownerId: string) => Promise<string[]>;
  gitCredentials: (ownerId: string) => Promise<ContainerGitCredential[]>;
}

export function createContainerData({
  documents,
  archives,
  savedWork,
  projects,
  cipher,
  providers,
  gitHosts,
  gitCredentials
}: ContainerDataParts): ContainerData {
  return {
    setup: {
      async read() {
        const files = await documents.read(currentOwnerId());
        const settings = openSettings(files, cipher);

        const kept = readJson<unknown>(PLUGINS_DOCUMENT, {}, files.read);
        const addedBuiltins = isRecord(kept) && Array.isArray(kept.addedBuiltins) ? kept.addedBuiltins : [];

        return {
          gitHosts: await gitHosts(currentOwnerId()),
          gitCredentials: await gitCredentials(currentOwnerId()),
          addedBuiltins: addedBuiltins.filter((repo): repo is string => typeof repo === 'string'),
          settings: containerSettings(files),
          providers: containerProviders(settings, providers),
          connectors: containerConnectors(files),
          archives: await archives.list()
        };
      },
      putSkill: (name, bytes) => archives.put(currentOwnerId(), 'skill', name, bytes),
      removeSkill: (name) => archives.remove(currentOwnerId(), 'skill', name),
      putPlugin: (folder, bytes) => archives.put(currentOwnerId(), 'plugin', folder, bytes),
      removePlugin: (folder) => archives.remove(currentOwnerId(), 'plugin', folder),
      putMarketplace: (name, bytes) => archives.put(currentOwnerId(), 'marketplace', name, bytes),
      removeMarketplace: (name) => archives.remove(currentOwnerId(), 'marketplace', name),
      setBuiltinMarketplaces: async (repos) => {
        await documents.update(currentOwnerId(), (files) => files.write(PLUGINS_DOCUMENT, JSON.stringify({ addedBuiltins: repos })));
      }
    },
    savedWork: {
      list: (projectId) => savedWork.list(projectId),
      async commit(projectId, work, replaces) {
        await savedWork.commit(currentOwnerId(), projectId, work, replaces);
        // A project made without an address has one once its repository was pushed somewhere.
        if (work.folder === '.' && isRemoteGitUrl(work.remoteUrl)) {
          await projects.recordRemoteUrl(projectId, withoutRemoteSignIn(work.remoteUrl));
        }
      },
      clear: (projectId, folder, replaces) => savedWork.clear(projectId, folder, replaces)
    }
  };
}
