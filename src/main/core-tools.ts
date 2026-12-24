/** The tools the app itself provides, domain by domain. Those of `contrib/` features come from the feature host. */
import type { AgentDeps } from './agent/service';
import { artifactTools } from './agent/tools/artifact-tools';
import type { NetworkApprovals } from './agent/network-approvals';
import { askTools } from './agent/tools/ask-tools';
import { chatTools } from './agent/tools/chat-tools';
import { checkTools } from './agent/tools/check-tools';
import { documentTools } from './agent/tools/doc-tools';
import { editTools } from './agent/tools/edit-tools';
import { gitTools, gitWriteTools } from './agent/tools/git-tools';
import { instructionTools } from './agent/tools/instruction-tools';
import { jobTools } from './agent/tools/job-tools';
import { lspTools } from './agent/tools/lsp-tools';
import { officeTools } from './agent/tools/office-tools';
import { planTools } from './agent/plan-mode';
import { searchTools } from './agent/tools/search-tools';
import { settingsTools, type SettingsToolDeps } from './agent/tools/settings-tools';
import { shellTools } from './agent/tools/shell-tools';
import { showTools } from './agent/tools/show-tools';
import { toolGroupTools } from './agent/tool-groups';
import { webTools } from './agent/tools/web-tools';
import type { ArtifactStore } from './artifacts';
import { browserTools } from './browser/tools';
import type { CommentStore } from './comments';
import type { computerTools } from './computer/tools';
import type { ThreadStore } from './db';
import type { TranscriptStore } from './transcript-store';
import type { Status } from '../shared/transcript';
import type { Huddle } from './huddle/feature';
import type { JobManager } from './jobs';
import type { LspService } from './lsp/service';
import { memoryTools, type MemoryStore } from './memory';
import type { OfficeLive } from './office-live';
import type { SandboxManager } from './sandbox';
import type { SearchService } from './search';
import type { Settings } from './settings';
import type { ShownStore } from './shown';
import type { WorkerStore } from './workers/store';
import { workerTools } from './workers/tools';
import { thumbnail } from './thumbnail';
import { getBrowser } from './window';
import { threadSandbox } from './thread-sandbox';

export interface CoreToolDeps {
  settings: Pick<Settings, 'sandbox' | 'searchProvider' | 'getSearchKey' | 'searxngUrl'>;
  threads: Pick<ThreadStore, 'get' | 'summary' | 'listScoped' | 'resourceThreadId' | 'sandboxChoice' | 'setPlan'>;
  transcripts: Pick<TranscriptStore, 'load' | 'searchScoped'>;
  sessionStatus: (threadId: string) => Status | null;
  sandbox: SandboxManager;
  networkApprovals: NetworkApprovals;
  artifacts: ArtifactStore;
  comments: CommentStore;
  officeLive: OfficeLive;
  shown: ShownStore;
  search: SearchService;
  lsp: LspService;
  memory: MemoryStore;
  jobs: JobManager;
  workers: WorkerStore;
  huddle: Huddle;
  computer: ReturnType<typeof computerTools>;
  rootOf: (threadId: string) => string | null;
  stopRun: (threadId: string) => void;
  canWake: (threadId: string) => boolean;
  startWorker: Parameters<typeof workerTools>[0]['startChat'];
  extensions: Omit<SettingsToolDeps, 'isWorker'>;
}

/** Read every time an agent is built, so a setting that switches tools on or off takes effect with the next run. */
export function coreTools(deps: CoreToolDeps): NonNullable<AgentDeps['tools']> {
  const { settings, threads, artifacts, huddle, networkApprovals, rootOf } = deps;
  const resourceOf = (id: string) => threads.resourceThreadId(id) ?? id;
  const getSandboxSettings = threadSandbox(settings, threads);
  const sandboxed = { sandboxManager: deps.sandbox, getSandboxSettings, rootOf };
  const webSearch = () => ({ provider: settings.searchProvider, apiKey: settings.getSearchKey(settings.searchProvider), searxngUrl: settings.searxngUrl });

  return () => [
    ...deps.computer,
    ...shellTools({ ...sandboxed, networkApprovals }),
    ...browserTools(getBrowser, thumbnail),
    ...artifactTools(artifacts, deps.comments, { resourceThreadId: resourceOf, actorOf: huddle.actorOf, claims: huddle.claiming }),
    ...officeTools(artifacts, resourceOf, deps.officeLive, { actorOf: huddle.actorOf, claims: huddle.claiming }),
    ...huddle.tools(),
    ...askTools(),
    ...showTools(deps.shown),
    ...toolGroupTools(),
    ...webTools(undefined, undefined, webSearch),
    ...documentTools(),
    ...searchTools(deps.search),
    ...lspTools(deps.lsp, deps.search),
    ...instructionTools(),
    ...settingsTools({ ...deps.extensions, isWorker: (id) => deps.workers.isWorker(id) }),
    ...editTools(),
    ...gitTools(),
    ...gitWriteTools(),
    ...workerTools({ workers: deps.workers, rootOf, stop: deps.stopRun, startChat: deps.startWorker }),
    ...chatTools({ threads, transcripts: deps.transcripts, workers: deps.workers, sessionStatus: deps.sessionStatus }),
    ...planTools({ isPlanning: (id) => !!threads.get(id)?.plan, setPlanning: (id, on) => threads.setPlan(id, on) }),
    ...checkTools(sandboxed),
    ...memoryTools(deps.memory),
    ...jobTools(deps.jobs, rootOf, { getSandboxSettings, networkApprovals, canWake: deps.canWake })
  ];
}
