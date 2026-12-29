// `ContainerData`: what only containers ask, carried out for the user whose container asks. Its table is `../operations.ts`.
import { isRecord } from '@mempengy/shared/guards';
import type { ModelProvider } from '../../agent/providers/types';
import type { ProjectData } from '../../data/types';
import type { GitCredentials } from '../../git-credentials';
import type { GitApprovals } from '../../git-egress/approvals';
import type { EgressPolicy } from '../../git-egress/egress';
import { isRemoteGitUrl, withoutRemoteSignIn } from '../../git-remote';
import { readJson, type TextFiles } from '../../json-file';
import { currentOwnerId } from '../../ownership';
import type { Cipher } from '../../settings';
import type { ContainerData, NewConnector } from '../protocol';
import type { UserArchives } from './archives';
import { DOCUMENTS_DIR, type UserDocuments } from './documents';
import { applyDocumentChanges } from './document-changes';
import type { SavedWorkStore } from './saved-work';
import { containerConnectors, containerProviders, containerSettings, openSettings } from './user-settings';

const PLUGINS_DOCUMENT = `${DOCUMENTS_DIR}/plugins.json`;

/** The documents the app itself keeps, which hold keys or are sent in a shape of their own. Every other is a feature's. */
const OWN_DOCUMENTS = new Set(['settings.json', 'secrets.json', 'mcp.json', 'mcp-oauth.json', 'plugins.json']);

const isFeatureDocument = (name: string) => !OWN_DOCUMENTS.has(name);

function featureDocuments(rows: ReadonlyMap<string, string>, files: TextFiles): Record<string, string> {
  const names = [...rows.keys()].filter((name) => !name.includes('/') && isFeatureDocument(name));

  return Object.fromEntries(names.map((name) => [name, files.read(`${DOCUMENTS_DIR}/${name}`) ?? '']));
}

const MCP_DOCUMENT = `${DOCUMENTS_DIR}/mcp.json`;
const serversIn = (files: TextFiles) => readJson<{ mcpServers?: Record<string, unknown> }>(MCP_DOCUMENT, {}, files.read).mcpServers ?? {};

async function addConnector(documents: UserDocuments, name: string, connector: NewConnector): Promise<void> {
  const ownerId = currentOwnerId();
  // A sign-in still kept for a name would be sent to whatever address now has it.
  const rows = await documents.rows(ownerId);
  const hasSignIn = rows.has(`mcp-oauth.json/${name}`);
  await documents.update(ownerId, (files) => {
    const servers = serversIn(files);
    if (hasSignIn || Object.hasOwn(servers, name)) {
      throw new Error(`There is already a connector named ${name}.`);
    }

    files.write(MCP_DOCUMENT, JSON.stringify({ mcpServers: { ...servers, [name]: connector } }, null, 2));
  });
}

async function removeConnector(documents: UserDocuments, name: string): Promise<void> {
  const ownerId = currentOwnerId();
  await documents.update(ownerId, (files) => {
    const { [name]: removed, ...servers } = serversIn(files);
    if (removed) {
      files.write(MCP_DOCUMENT, JSON.stringify({ mcpServers: servers }, null, 2));
    }
  });
  await documents.write(ownerId, new Map([[`mcp-oauth.json/${name}`, null]]));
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
  git: { credentials: Pick<GitCredentials, 'list'>; approvals: GitApprovals; policy: EgressPolicy };
  /** The hosts git in the user's container is pointed at. */
  gitHosts: (ownerId: string) => Promise<string[]>;
}

type AgentChanges = 'changeDocument' | 'setSkillEnabled' | 'setPluginEnabled' | 'addConnector' | 'removeConnector';

/** What the agent changes in its container, made here on what is kept now. */
function agentChanges({
  documents,
  isAgentDocument,
  archives,
  cipher
}: Pick<ContainerDataParts, 'documents' | 'isAgentDocument' | 'archives' | 'cipher'>): Pick<ContainerData['setup'], AgentChanges> {
  return {
    changeDocument: async (name, changes) => {
      if (!isFeatureDocument(name) || !isAgentDocument(name)) {
        throw new Error(`A computer may not write ${name}.`);
      }

      const file = `${DOCUMENTS_DIR}/${name}`;
      await documents.update(currentOwnerId(), (files) => files.write(file, applyDocumentChanges(files.read(file), changes)));
    },
    setSkillEnabled: async (id, isEnabled) => {
      await documents.update(currentOwnerId(), (files) => {
        const settings = openSettings(files, cipher);
        const others = settings.disabledSkills.filter((disabled) => disabled !== id);
        settings.setDisabledSkills(isEnabled ? others : [...others, id]);
      });
    },
    setPluginEnabled: (folder, isEnabled) => archives.setEnabled(currentOwnerId(), 'plugin', folder, isEnabled),
    addConnector: (name, connector) => addConnector(documents, name, connector),
    removeConnector: (name) => removeConnector(documents, name)
  };
}

/** What a container may ask about git credentials: which there are, and whether a chat may use one. */
function containerGit(git: ContainerDataParts['git']): ContainerData['git'] {
  return {
    async credentials() {
      const list = await git.credentials.list(currentOwnerId());

      return list.map(({ id, label, host, pathPrefix, needsSignIn, isAutoApproved }) => {
        const isAsked = git.policy.requireApproval && !isAutoApproved;

        return { id, label, host, pathPrefix, needsSignIn, isAutoApproved: !isAsked };
      });
    },
    async isAllowed(chatId, credentialId) {
      const list = await git.credentials.list(currentOwnerId());
      const credential = list.find((entry) => entry.id === credentialId);

      return !!credential && (!git.policy.requireApproval || credential.isAutoApproved || git.approvals.isAllowed(chatId, credentialId));
    }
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
  git,
  gitHosts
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
          addedBuiltins: addedBuiltins.filter((repo): repo is string => typeof repo === 'string'),
          settings: containerSettings(files),
          providers: containerProviders(settings, providers),
          connectors: containerConnectors(files),
          archives: await archives.list(),
          documents: featureDocuments(await documents.rows(currentOwnerId()), files)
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
      },
      ...agentChanges({ documents, isAgentDocument, archives, cipher })
    },
    git: containerGit(git),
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
