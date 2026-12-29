import type { Steer } from '@mempengy/shared/events';
import { mkdtempSync, rmSync } from 'node:fs';
import { collectFiles, restoreFiles } from './turn-files';
import type { ToolConfig } from '../../agent/tools/tool-helpers';
import { DynamicStructuredTool } from '@langchain/core/tools';
import { join } from 'node:path';
import { McpManager } from '../../agent/mcp';
import { writeJson } from '../../json-file';
import { AgentService } from '../../agent/service';
import { InMemoryCheckpointer } from '../../agent/checkpointer';
import { NetworkApprovals } from '../../agent/network-approvals';
import { askTools } from '../../agent/tools/ask-tools';
import { checkTools } from '../../agent/tools/check-tools';
import { documentTools } from '../../agent/tools/doc-tools';
import { editTools } from '../../agent/tools/edit-tools';
import { instructionTools } from '../../agent/tools/instruction-tools';
import { jobTools } from '../../agent/tools/job-tools';
import { searchTools } from '../../agent/tools/search-tools';
import { shellTools } from '../../agent/tools/shell-tools';
import { planTools } from '../../agent/plan-mode';
import { toolGroupTools } from '../../agent/tool-groups';
import type { Emit } from '../../agent/stream-normalizer';
import { DEFAULT_SANDBOX_SETTINGS, type SandboxSettings } from '../../sandbox';
import { TurnModel } from './turn-model';
import type { stageSkills } from './turn-skills';
import type { Turn, TurnChannel, TurnRunner } from './turns';
import type { UnsavedRepository } from '../../unsaved-work';
import type { OutputsPublisher } from '../../outputs-sync';

class TurnSaver extends InMemoryCheckpointer {
  constructor(
    private readonly threadId: string,
    private readonly channel: TurnChannel,
    private readonly spillDir: string
  ) {
    super();
  }

  private persist() {
    return this.channel.request({
      kind: 'checkpoint',
      spill: collectFiles(this.spillDir),
      saved: {
        storage: this.storage[this.threadId] ?? {},
        writes: this.writes,
        latest: this.latestCheckpointId(this.threadId)
      }
    });
  }

  override async put(...args: Parameters<InMemoryCheckpointer['put']>) {
    const result = await super.put(...args);
    await this.persist();

    return result;
  }

  override async putWrites(...args: Parameters<InMemoryCheckpointer['putWrites']>) {
    await super.putWrites(...args);
    await this.persist();
  }
}

function localTools(turn: Turn, workspace: Parameters<TurnRunner>[1], approvals: NetworkApprovals, channel: TurnChannel) {
  const rootOf = () => turn.options.workspace;
  const getSandboxSettings = () => turn.options.sandbox ?? DEFAULT_SANDBOX_SETTINGS;
  const sandboxed = { exec: workspace.exec, context: workspace.context, getSandboxSettings, rootOf };
  const isPlanning = () => turn.isPlanning;

  return [
    ...shellTools({ ...sandboxed, networkApprovals: approvals }),
    ...askTools(),
    ...toolGroupTools(),
    ...documentTools(workspace.files),
    ...editTools(workspace.files),
    ...searchTools(workspace.search, workspace.context),
    ...instructionTools(),
    ...checkTools(sandboxed),
    ...jobTools(workspace.jobs, rootOf, { getSandboxSettings, networkApprovals: approvals }),
    ...planTools({
      isPlanning,
      setPlanning: (_threadId, isPlanning) => {
        turn.isPlanning = isPlanning;
        void channel.request({ kind: 'plan', isPlanning }).catch(() => undefined);
      }
    })
  ];
}

export function createTurnRunner(dataDir: string, skills: Awaited<ReturnType<typeof stageSkills>>): TurnRunner {
  return async (turn, workspace, channel) => {
    const { options } = turn;
    const { threadId } = options;
    const spillDir = mkdtempSync(join(dataDir, 'spill-'));
    restoreFiles(spillDir, turn.spill ?? []);
    const checkpointer = new TurnSaver(threadId, channel, spillDir);
    checkpointer.restore(threadId, turn.saved);
    const networkApprovals = new NetworkApprovals();
    if (turn.hasNetwork) {
      networkApprovals.allow(threadId);
    }

    const hasContainerAccess = options.sandbox?.enabled === false;
    const sandbox: SandboxSettings | undefined = options.sandbox;
    if (sandbox?.enabled && (!sandbox.engine || sandbox.engine === 'auto' || sandbox.engine === 'container')) {
      sandbox.engine = 'bubblewrap';
    }

    const controlTools = (turn.controlTools ?? []).map(
      ({ name, description, schema }) =>
        new DynamicStructuredTool({
          name,
          description,
          schema,
          func: async (args, _manager, config) =>
            channel.request({ kind: 'tool', name, args: args as Record<string, unknown>, callId: (config as ToolConfig)?.toolCall?.id ?? '' })
        })
    );
    const connectorDir = mkdtempSync(join(dataDir, 'connectors-'));
    const connectorPath = join(connectorDir, 'mcp.json');
    writeJson(connectorPath, { mcpServers: turn.connectors ?? {} });
    const connectors = new McpManager(connectorPath);
    const agent = new AgentService({
      externalTools: async () => [...(await connectors.tools()), ...controlTools.filter(({ name }) => turn.externalTools?.includes(name))],
      hasContainerAccess,
      checkpointer,
      networkApprovals,
      files: hasContainerAccess ? () => workspace.files({ workspace: '/' }) : workspace.files,
      context: workspace.context,
      tools: () => [...localTools(turn, workspace, networkApprovals, channel), ...controlTools.filter(({ name }) => !turn.externalTools?.includes(name))],
      resolveModel: (model, variant) => new TurnModel(channel, model, variant),
      contextLimit: (model) => turn.models[model].limit,
      seesImages: (model) => turn.models[model].vision,
      takesImagesInToolResults: (model) => turn.models[model].toolImages,
      helperModels: () => turn.helperModels,
      orchestrator: () => turn.orchestrator,
      allowedCommands: () => turn.allowedCommands,
      isPlanning: () => turn.isPlanning,
      unsavedWork: turn.unsavedBranch
        ? () => ({ branch: turn.unsavedBranch!, find: () => channel.request({ kind: 'unsaved-work' }) as Promise<UnsavedRepository[]> })
        : undefined,
      outputs: turn.publishesOutputs
        ? () => ({
            publish: () => channel.request({ kind: 'publish-outputs' }) as ReturnType<OutputsPublisher['publish']>,
            isFreshComputer: () => channel.request({ kind: 'fresh-computer' }) as Promise<boolean>
          })
        : undefined,
      spillDir,
      personal: {
        instructions: () => turn.instructions,
        aboutUser: () => turn.aboutUser ?? '',
        ...(turn.profile ? { profile: () => turn.profile! } : {}),
        ...skills
      }
    });
    try {
      return await executeTurn(agent, turn, channel);
    } finally {
      await connectors.close();
      rmSync(connectorDir, { recursive: true, force: true });
      rmSync(spillDir, { recursive: true, force: true });
    }
  };
}

async function executeTurn(agent: AgentService, turn: Turn, channel: TurnChannel) {
  const { options, input } = turn;
  const { threadId } = options;
  const stop = () => agent.stop(threadId);
  channel.signal.addEventListener('abort', stop, { once: true });
  try {
    if (input.kind === 'complete') {
      return await agent.complete(threadId, options.model, input.prompt, input.timeoutMs);
    }

    const events: Promise<unknown>[] = [];
    const emit: Emit = (event) => {
      const sent = channel.request({ kind: 'event', event });
      events.push(sent);
      void sent.catch(stop);
    };

    const steer = async (task?: string): Promise<Steer[]> => {
      const messages = (await channel.request({ kind: 'steer', task })) as { index: number; content: Steer['content'] }[];

      return messages.map(({ content, index }) => ({
        content,
        record: () => {
          void channel.request({ kind: 'steered', index }).catch(stop);
        }
      }));
    };

    const run = { ...options, steer };
    const actions = {
      send: () => agent.send(run, input.kind === 'send' ? input.content : '', emit),
      resume: () => agent.resume(run, input.kind === 'resume' ? input.decisions : [], emit),
      answer: () => agent.answer(run, input.kind === 'answer' ? input.answers : null, emit),
      compact: () => agent.compact(run, emit)
    };
    await actions[input.kind]();
    await Promise.all(events);

    return null;
  } finally {
    channel.signal.removeEventListener('abort', stop);
  }
}
