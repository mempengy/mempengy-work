/** The tools the app itself provides, domain by domain. Those of `contrib/` features come from the feature host. */
import type { AgentDeps } from './agent/service';
import { artifactTools } from './agent/tools/artifact-tools';
import { askTools } from './agent/tools/ask-tools';
import { checkTools } from './agent/tools/check-tools';
import { codegraphTools } from './agent/tools/codegraph-tools';
import { documentTools } from './agent/tools/doc-tools';
import { editTools } from './agent/tools/edit-tools';
import { gitTools, gitWriteTools } from './agent/tools/git-tools';
import { instructionTools } from './agent/tools/instruction-tools';
import { jobTools } from './agent/tools/job-tools';
import { lspTools } from './agent/tools/lsp-tools';
import { officeTools } from './agent/tools/office-tools';
import { planTools } from './agent/plan-mode';
import { searchTools } from './agent/tools/search-tools';
import { shellTools } from './agent/tools/shell-tools';
import { showTools } from './agent/tools/show-tools';
import { toolGroupTools } from './agent/tool-groups';
import { webTools } from './agent/tools/web-tools';
import type { ArtifactStore } from './artifacts';
import { browserTools } from './browser/tools';
import type { CodeGraphService } from './codegraph/service';
import type { CommentStore } from './comments';
import type { computerTools } from './computer/tools';
import type { ThreadStore } from './db';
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
import { getBrowser } from './window';

export interface CoreToolDeps {
  settings: Settings;
  threads: ThreadStore;
  sandbox: SandboxManager;
  artifacts: ArtifactStore;
  comments: CommentStore;
  officeLive: OfficeLive;
  shown: ShownStore;
  search: SearchService;
  lsp: LspService;
  codegraph: CodeGraphService;
  memory: MemoryStore;
  jobs: JobManager;
  workers: WorkerStore;
  huddle: Huddle;
  computer: ReturnType<typeof computerTools>;
  rootOf: (threadId: string) => string | null;
  stopRun: (threadId: string) => void;
  startWorker: Parameters<typeof workerTools>[0]['startChat'];
}

/** Read every time an agent is built, so a setting that switches tools on or off takes effect with the next run. */
export function coreTools(d: CoreToolDeps): NonNullable<AgentDeps['tools']> {
  const { settings, threads, artifacts, huddle, rootOf } = d;
  const resourceOf = (id: string) => threads.resourceThreadId(id) ?? id;
  const sandboxed = { sandboxManager: d.sandbox, getSandboxSettings: () => settings.sandbox, rootOf };
  const webSearch = () => ({ provider: settings.searchProvider, apiKey: settings.getSearchKey(settings.searchProvider), searxngUrl: settings.searxngUrl });

  return () => [
    ...(settings.computerUse ? d.computer : []),
    ...shellTools(sandboxed),
    ...browserTools(getBrowser),
    ...artifactTools(artifacts, d.comments, resourceOf, huddle.actorOf, huddle.claiming),
    ...officeTools(artifacts, resourceOf, d.officeLive, huddle.actorOf),
    ...huddle.tools(),
    ...askTools(),
    ...showTools(d.shown),
    ...toolGroupTools(),
    ...webTools(undefined, undefined, webSearch),
    ...documentTools(),
    ...searchTools(d.search),
    ...lspTools(d.lsp, d.search),
    ...(settings.codegraphEnabled ? codegraphTools(d.codegraph) : []),
    ...instructionTools(),
    ...editTools(),
    ...gitTools(),
    ...gitWriteTools(),
    ...workerTools({ workers: d.workers, rootOf, stop: d.stopRun, startChat: d.startWorker }),
    ...planTools({ isPlanning: (id) => !!threads.get(id)?.plan, setPlanning: (id, on) => threads.setPlan(id, on) }),
    ...checkTools(sandboxed),
    ...memoryTools(d.memory),
    ...jobTools(d.jobs, rootOf, { getSandboxSettings: () => settings.sandbox })
  ];
}
