import { convertToOpenAITool } from '@langchain/core/utils/function_calling';
import { ToolMessage } from '@langchain/core/messages';
import type { StructuredToolInterface } from '@langchain/core/tools';
import type { RunOptions, Steer } from '@mempengy/shared/events';
import type { DatabaseSaver } from '../agent/checkpointer';
import type { Emit } from '../agent/stream-normalizer';
import { runInThread } from '../agent/providers/thread-context';
import { currentLease, runWithLease, assertHeld, LeaseLostError } from '../run-leases';
import { runAsOwner } from '../ownership';
import { streamModel } from '../workspace/remote/turn-model';
import type { Turn, TurnHandler, TurnInput, TurnRequest } from '../workspace/remote/turns';
import type { AgentParts } from './agent';
import { outputsOf, scopeOfChat, unsavedWorkOf } from './temporary-chats';

async function prepareTurn(parts: AgentParts, saver: DatabaseSaver, options: RunOptions, input: TurnInput): Promise<Turn> {
  const { settings, providers, threads } = parts.models;
  const { steer: _steer, ...serializable } = options;
  const helperModels = settings.public().helperModels;
  const orchestrator = settings.orchestrator;
  const ids = new Set([options.model, ...Object.values(helperModels), orchestrator.build, orchestrator.explore]);
  const models: Turn['models'] = {};
  for (const id of ids) {
    if (id) {
      models[id] = { limit: providers.contextLimit(id), vision: providers.seesImages(id), toolImages: providers.takesImagesInToolResults(id) };
    }
  }

  return {
    extensions: await parts.installations?.files(),
    spill: await parts.installations?.spill(await saver.spillManifest(options.threadId)),
    skillSources: parts.extensions.skills.sources(null),
    options: serializable,
    input,
    saved: saver.exportThread(options.threadId),
    instructions: settings.instructions,
    profile: settings.profile,
    helperModels,
    orchestrator,
    models,
    allowedCommands: await parts.stores.projects.allowedCommandsOf(options.threadId),
    isPlanning: !!threads.cached(options.threadId)?.plan,
    hasNetwork: parts.services.networkApprovals.isAllowed(options.threadId)
  };
}

export function createDispatch(parts: AgentParts, saver: DatabaseSaver, control: () => StructuredToolInterface[], aboutUser: () => string) {
  const publishedOutputs = new Map<string, Map<string, string>>();

  return async (options: RunOptions, input: TurnInput, emit: Emit, signal: AbortSignal) => {
    const { threadId } = options;
    const scope = scopeOfChat(parts.models.threads, threadId);
    const lease = currentLease();
    if (!scope || !lease || lease.threadId !== threadId) {
      throw new Error('The chat has no active run assignment.');
    }

    const { provisioning, runtimes } = parts.services;
    const result = await provisioning.provision({ ...scope, startedBy: 'harness' });
    if (result.status !== 'ready') {
      throw new Error(result.message);
    }

    const runtime = runtimes.runtimeFor(scope.ownerId, scope.workspaceId);
    if (!runtime || runtime.runtimeId !== result.runtimeId) {
      throw new Error('The computer is no longer available.');
    }

    const turn = await prepareTurn(parts, saver, options, input);
    turn.aboutUser = aboutUser();
    const guards = { threads: parts.models.threads, services: parts.services, workspace: runtime.workspace };
    const unsaved = unsavedWorkOf(threadId, guards);
    const outputs = outputsOf(threadId, { ...guards, artifacts: parts.stores.artifacts, seen: publishedOutputs });
    turn.unsavedBranch = unsaved?.branch;
    turn.publishesOutputs = !!outputs;
    const external = await parts.extensions.mcp.tools();
    turn.externalTools = external.map(({ name }) => name);
    turn.connectors = parts.extensions.mcp.localConnectors();
    const tools = new Map([...control(), ...external].map((tool) => [tool.name, tool]));
    turn.controlTools = [...tools.values()].map((tool) => ({
      name: tool.name,
      description: tool.description,
      schema: convertToOpenAITool(tool).function.parameters ?? {}
    }));
    const handle = controlRequests({ parts, saver, options, turn, tools, emit, signal, unsaved, outputs });
    const release = parts.extensions.mcp.hold();
    try {
      return await runtime.runTurn(turn, handle, signal);
    } finally {
      release();
    }
  };
}

interface Assignment {
  parts: AgentParts;
  saver: DatabaseSaver;
  options: RunOptions;
  turn: Turn;
  tools: Map<string, StructuredToolInterface>;
  emit: Emit;
  signal: AbortSignal;
  unsaved: ReturnType<typeof unsavedWorkOf>;
  outputs: ReturnType<typeof outputsOf>;
}

async function runGuard(assignment: Assignment, kind: 'unsaved-work' | 'publish-outputs' | 'fresh-computer') {
  const { options, unsaved, outputs } = assignment;
  const folders = [options.workspace, ...(options.readOnlyFolders ? [] : (options.folders ?? []))];
  if (kind === 'unsaved-work') {
    if (!unsaved) {
      throw new Error('Unsaved-work checking is unavailable.');
    }

    return unsaved.find(folders);
  }

  if (!outputs) {
    throw new Error('Output publishing is unavailable.');
  }

  return kind === 'publish-outputs' ? outputs.publish(folders) : outputs.isFreshComputer();
}

function controlRequests(assignment: Assignment): TurnHandler {
  const { parts, saver, options, turn, emit, signal } = assignment;
  const { threadId } = options;
  const scope = scopeOfChat(parts.models.threads, threadId)!;
  const lease = currentLease()!;
  const steering: Steer[] = [];
  const handle: TurnHandler = async (request, chunk) => {
    await checkAssignment(assignment);
    switch (request.kind) {
      case 'tool':
        return invokeControlTool(assignment, request);
      case 'unsaved-work':
      case 'publish-outputs':
      case 'fresh-computer':
        return runGuard(assignment, request.kind);
      case 'plan':
        return parts.models.threads.setPlan(threadId, request.isPlanning);
      case 'event':
        if ('threadId' in request.event && request.event.threadId !== threadId) {
          throw new Error('An event belongs to another chat.');
        }

        emit(request.event);

        return;
      case 'checkpoint': {
        const manifest = await parts.installations?.saveSpill(request.spill ?? [], await saver.spillManifest(threadId));

        return saver.saveThread(threadId, request.saved, manifest);
      }

      case 'steer': {
        const messages = (await options.steer?.(request.task)) ?? [];

        return messages.map((message) => ({ content: message.content, index: steering.push(message) - 1 }));
      }

      case 'steered': {
        const message = steering[request.index];
        if (message) {
          delete steering[request.index];
          message.record();
        }

        return;
      }

      case 'model':
        if (!Object.hasOwn(turn.models, request.model)) {
          throw new Error('This model is outside the turn assignment.');
        }

        return runInThread(
          threadId,
          async () => {
            const model = await parts.models.providers.resolveModel(request.model, request.variant);
            await streamModel(model, request, signal, chunk);
          },
          signal
        );
    }
  };

  let pending: Promise<unknown> = Promise.resolve();

  return (request, chunk) => {
    const execute = () => runAsOwner(scope.ownerId, () => runWithLease(lease, () => handle(request, chunk)));
    if (request.kind === 'model') {
      return execute();
    }

    const operation = pending.then(execute);
    pending = operation.catch(() => undefined);

    return operation;
  };
}

async function checkAssignment({ parts, options, signal }: Assignment) {
  const { threadId } = options;
  signal.throwIfAborted();
  await assertHeld(parts.models.appDb, threadId);
  const current = await parts.models.appDb.selectFrom('run_leases').select(['holder_id', 'expires_at']).where('thread_id', '=', threadId).executeTakeFirst();
  if (current?.holder_id !== parts.models.leases.holderId || Number(current.expires_at) <= Date.now()) {
    throw new LeaseLostError(threadId);
  }
}

async function invokeControlTool({ parts, turn, options, tools, signal }: Assignment, request: Extract<TurnRequest, { kind: 'tool' }>) {
  const tool = tools.get(request.name);
  if (!tool || !request.callId) {
    throw new Error('Unknown control tool.');
  }

  const approved =
    turn.input.kind === 'resume' &&
    turn.input.approvedCalls?.some(
      (call) => call.id === request.callId && call.name === request.name && JSON.stringify(call.args) === JSON.stringify(request.args)
    );
  if (!approved && request.name === 'credential_access' && parts.services.networkApprovals.needsGitApproval(options.threadId, request.args)) {
    throw new Error('This credential requires approval.');
  }

  if (!approved && turn.externalTools?.includes(request.name) && options.permission !== 'auto') {
    throw new Error('This connector requires approval.');
  }

  const result = await tool.invoke(
    { type: 'tool_call', id: request.callId, name: request.name, args: request.args },
    { configurable: { thread_id: options.threadId, workspace: options.workspace, model: options.model }, signal }
  );
  if (/^(skill|plugin|marketplace|connector)_/.test(tool.name)) {
    await parts.installations?.save();
  }

  return ToolMessage.isInstance(result) ? result.content : result;
}
