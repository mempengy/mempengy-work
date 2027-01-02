// `ContainerData`: what only containers ask, carried out for the user whose container asks. Its table is `../operations.ts`.
import type { ModelProvider } from '../../agent/providers/types';
import type { ProjectData } from '../../data/types';
import { isRemoteGitUrl, withoutRemoteSignIn } from '../../git-remote';
import { currentOwnerId } from '../../ownership';
import type { Cipher } from '../../settings';
import type { GitServerInfo } from '@mempengy/shared/git-hosting/types';
import type { ClientBridgeSnapshot, ContainerData, ContainerGitAccount, NewConnector } from '../protocol';
import type { UserArchives } from './archives';
import { readDocumentText, readObjectRows, type Rows, type UserDocuments } from './documents';
import { applyDocumentChanges } from './document-changes';
import type { SavedWorkStore } from './saved-work';
import type { ManagedProvider } from './managed-secrets';
import { containerConnectors, containerProviders, containerSettings, openSettingsFromRows } from './user-settings';

/** The documents the app itself keeps, which hold keys or are sent in a shape of their own. Every other is a feature's. */
const OWN_DOCUMENTS = new Set(['settings.json', 'secrets.json', 'mcp.json', 'mcp-oauth.json', 'plugins.json']);

const isFeatureDocument = (name: string) => !OWN_DOCUMENTS.has(name);

function featureDocuments(rows: Rows): Record<string, string> {
  const names = [...rows.keys()].filter((name) => !name.includes('/') && isFeatureDocument(name));

  return Object.fromEntries(names.map((name) => [name, readDocumentText(rows, name) ?? '']));
}

async function addConnector(documents: UserDocuments, name: string, connector: NewConnector): Promise<void> {
  await documents.updateRows(currentOwnerId(), (rows, record) => {
    // A sign-in still kept for a name would be sent to whatever address now has it. Read under the same lock as the change, so that
    // none arrives in between.
    const signInRaw = rows.get(`mcp-oauth.json/${name}`);
    const hasSignIn = !!signInRaw && Object.keys(JSON.parse(signInRaw) as object).length > 0;
    if (hasSignIn || rows.has(`mcp.json/${name}`)) {
      throw new Error(`There is already a connector named ${name}.`);
    }

    record(
      new Map([
        ['mcp.json', '{}'],
        [`mcp.json/${name}`, JSON.stringify(connector)]
      ])
    );
  });
}

async function removeConnector(documents: UserDocuments, name: string): Promise<void> {
  await documents.updateRows(currentOwnerId(), (rows, record) => {
    const changes = new Map<string, string | null>();
    if (rows.has(`mcp.json/${name}`)) {
      changes.set(`mcp.json/${name}`, null);
    }

    if (rows.has(`mcp-oauth.json/${name}`)) {
      changes.set(`mcp-oauth.json/${name}`, null);
    }

    if (changes.size) {
      record(changes);
    }
  });
}

export interface ContainerDataParts {
  documents: UserDocuments;
  /** Whether a feature declares a file of its own as one the agent writes. */
  isAgentDocument: (name: string) => boolean;
  archives: UserArchives;
  savedWork: SavedWorkStore;
  projects: ProjectData;
  cipher: Cipher;
  /** The providers that features contribute. */
  providers: readonly ModelProvider[];
  managedProviders?: readonly ManagedProvider[];
  /** The hosts git in the user's container is pointed at. */
  gitHosts: (ownerId: string) => Promise<string[]>;
  gitServers: (ownerId: string) => Promise<GitServerInfo[]>;
  gitAccounts: (ownerId: string) => Promise<ContainerGitAccount[]>;
  /** What the user's connected Desktop client(s) currently bridge to their container. */
  clientBridgeSnapshot?: (ownerId: string) => ClientBridgeSnapshot;
}

type AgentChanges = 'changeDocument' | 'setSkillEnabled' | 'setPluginEnabled' | 'addConnector' | 'removeConnector';

/** What the agent changes in its container, made here on what is kept now. */
function agentChanges({
  documents,
  isAgentDocument,
  archives
}: Pick<ContainerDataParts, 'documents' | 'isAgentDocument' | 'archives'>): Pick<ContainerData['setup'], AgentChanges> {
  return {
    changeDocument: async (name, changes) => {
      if (!isFeatureDocument(name) || !isAgentDocument(name)) {
        throw new Error(`A computer may not write ${name}.`);
      }

      await documents.updateDocument(currentOwnerId(), name, (current) => applyDocumentChanges(current, changes));
    },
    setSkillEnabled: async (id, isEnabled) => {
      await documents.updateField<string[], void>(currentOwnerId(), 'settings.json', 'disabledSkills', (current) => {
        const others = (current ?? []).filter((disabled) => disabled !== id);

        return { next: isEnabled ? others : [...others, id], result: undefined };
      });
    },
    setPluginEnabled: (folder, isEnabled) => archives.setEnabled(currentOwnerId(), 'plugin', folder, isEnabled),
    addConnector: (name, connector) => addConnector(documents, name, connector),
    removeConnector: (name) => removeConnector(documents, name)
  };
}

export function createContainerData({
  documents,
  isAgentDocument,
  archives,
  savedWork,
  projects,
  cipher,
  providers,
  managedProviders,
  gitHosts,
  gitServers,
  gitAccounts,
  clientBridgeSnapshot
}: ContainerDataParts): ContainerData {
  return {
    setup: {
      async read() {
        const rows = await documents.rows(currentOwnerId());
        const settings = openSettingsFromRows(rows, cipher);
        const kept = readObjectRows(rows, 'plugins.json').addedBuiltins;
        const addedBuiltins = Array.isArray(kept) ? kept : [];

        return {
          gitHosts: await gitHosts(currentOwnerId()),
          gitServers: await gitServers(currentOwnerId()),
          gitAccounts: await gitAccounts(currentOwnerId()),
          addedBuiltins: addedBuiltins.filter((repo): repo is string => typeof repo === 'string'),
          settings: containerSettings(rows),
          providers: containerProviders(settings, providers, managedProviders),
          connectors: containerConnectors(rows),
          archives: await archives.list(),
          documents: featureDocuments(rows),
          ...(clientBridgeSnapshot ? { clientBridge: clientBridgeSnapshot(currentOwnerId()) } : {})
        };
      },
      putSkill: (name, bytes) => archives.put(currentOwnerId(), 'skill', name, bytes),
      removeSkill: (name) => archives.remove(currentOwnerId(), 'skill', name),
      putGithubSkill: (name, bytes) => archives.put(currentOwnerId(), 'githubSkill', name, bytes),
      removeGithubSkill: (name) => archives.remove(currentOwnerId(), 'githubSkill', name),
      putPlugin: (folder, bytes) => archives.put(currentOwnerId(), 'plugin', folder, bytes),
      removePlugin: (folder) => archives.remove(currentOwnerId(), 'plugin', folder),
      putMarketplace: (name, bytes) => archives.put(currentOwnerId(), 'marketplace', name, bytes),
      removeMarketplace: (name) => archives.remove(currentOwnerId(), 'marketplace', name),
      setBuiltinMarketplaces: async (repos) => {
        await documents.putField(currentOwnerId(), 'plugins.json', 'addedBuiltins', repos);
      },
      ...agentChanges({ documents, isAgentDocument, archives })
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
