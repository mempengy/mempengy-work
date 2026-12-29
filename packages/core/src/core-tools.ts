/** The tools the app itself provides, domain by domain. Those of `contrib/` features come from the feature host. */
import { kindHas } from '@mempengy/shared/thread-kinds';
import type { AgentDeps } from './agent/service';
import { artifactTools } from './agent/tools/artifact-tools';
import type { NetworkApprovals } from './agent/network-approvals';
import { askTools } from './agent/tools/ask-tools';
import { chatTools } from './agent/tools/chat-tools';
import { checkTools } from './agent/tools/check-tools';
import { documentTools } from './agent/tools/doc-tools';
import { editTools } from './agent/tools/edit-tools';
import { instructionTools } from './agent/tools/instruction-tools';
import { gitTools, type GitAccess } from './agent/tools/git-tools';
import { provisionTools, type ProvisionAccess } from './agent/tools/provision-tools';
import { jobTools } from './agent/tools/job-tools';
import { planTools } from './agent/plan-mode';
import { searchTools } from './agent/tools/search-tools';
import { settingsTools, type SettingsToolDeps } from './agent/tools/settings-tools';
import { shellTools } from './agent/tools/shell-tools';
import { toolGroupTools } from './agent/tool-groups';
import { MAX_OFFICE_BYTES, type ArtifactStore } from './artifacts';
import type { CommentStore } from './comments';
import type { ThreadStore } from './db';
import type { TranscriptStore } from './transcript-store';
import type { Status } from '@mempengy/shared/transcript';
import type { FirstParty } from './first-party';
import type { Workspace } from './workspace';
import type { Settings } from './settings';
import { threadSandbox } from './thread-sandbox';

/** A file of the chat's computer, refused before it is read when it is too large to keep. */
async function readSized(panel: Workspace['panel'], path: string): Promise<Uint8Array> {
  const found = await panel.stat(path);
  if (!found || found.isDirectory) {
    throw new Error('That is not a file.');
  }

  if (found.size > MAX_OFFICE_BYTES) {
    throw new Error('That file is larger than 30 MB, which is the most that is kept.');
  }

  return panel.readBytes(path);
}

export interface CoreToolDeps {
  settings: Pick<Settings, 'sandbox'>;
  threads: Pick<ThreadStore, 'get' | 'summary' | 'listScoped' | 'cached' | 'cachedResourceThreadId' | 'cachedSandboxChoice' | 'setPlan'>;
  transcripts: Pick<TranscriptStore, 'load' | 'searchScoped'>;
  sessionStatus: (threadId: string) => Status | null;
  networkApprovals: NetworkApprovals;
  artifacts: ArtifactStore;
  comments: CommentStore;
  /** The machine the chat's files, commands, jobs and searches are on. */
  workspace: Workspace;
  firstParty: FirstParty;
  rootOf: (threadId: string) => Promise<string | null> | string | null;
  /** What features say about the chats they made. */
  describeChat: (threadId: string) => string | undefined;
  stopRun: (threadId: string) => void;
  canWake: (threadId: string) => boolean;
  /** The person's git credentials, for the tool that asks to use one. */
  git?: GitAccess;
  /** Starts the project's computer, where the server can. The tool is offered only then. */
  provisioning?: ProvisionAccess;
  extensions: Omit<SettingsToolDeps, 'worksAlone'>;
}

export function controlTools(deps: CoreToolDeps) {
  const { threads, artifacts, firstParty } = deps;
  const worksAlone = (id: string) => kindHas(threads.cached(id)?.kind, 'worksAlone');
  const resourceOf = (id: string) => threads.cachedResourceThreadId(id);

  return () => [
    ...artifactTools(artifacts, deps.comments, {
      resourceThreadId: resourceOf,
      actorOf: firstParty.actorOf,
      claims: firstParty.claiming,
      readComputerFile: (path) => readSized(deps.workspace.panel, path)
    }),
    ...settingsTools({ ...deps.extensions, worksAlone }),
    ...chatTools({ threads, transcripts: deps.transcripts, worksAlone, sessionStatus: deps.sessionStatus, describeChat: deps.describeChat }),
    ...(deps.git ? gitTools(deps.git) : [])
  ];
}

/** Read every time an agent is built, so a setting that switches tools on or off takes effect with the next run. */
export function coreTools(deps: CoreToolDeps): NonNullable<AgentDeps['tools']> {
  const { settings, threads, networkApprovals, rootOf } = deps;
  const getSandboxSettings = threadSandbox(settings, threads);
  const sandboxed = { exec: deps.workspace.exec, context: deps.workspace.context, getSandboxSettings, rootOf };

  return () => [
    ...shellTools({ ...sandboxed, networkApprovals }),
    ...controlTools(deps)(),
    ...deps.firstParty.tools(),
    ...askTools(),
    ...toolGroupTools(),
    ...documentTools(deps.workspace.files),
    ...searchTools(deps.workspace.search, deps.workspace.context),
    ...instructionTools(),
    ...editTools(deps.workspace.files),
    ...planTools({ isPlanning: (id) => !!threads.cached(id)?.plan, setPlanning: (id, on) => void threads.setPlan(id, on) }),
    ...checkTools(sandboxed),
    ...(deps.provisioning?.isAvailable() ? provisionTools(deps.provisioning) : []),
    ...jobTools(deps.workspace.jobs, rootOf, { getSandboxSettings, networkApprovals, canWake: deps.canWake })
  ];
}
