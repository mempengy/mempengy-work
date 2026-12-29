// What one agent is built from: the models it uses, the key it is cached under and the blueprint handed to the factory.
import type { HelperUsage } from './helper-usage';
import type { DelegationState } from './delegation-gate';
import type { BaseLanguageModel } from '@langchain/core/language_models/base';
import type { RunOptions } from '@mempengy/shared/events';
import { profileBlock } from '../instructions';
import { type AgentParts, HELPER_ROLES, roleKey, type ServiceDeps } from './agent-deps';
import { type AgentBlueprint, modelIdsFor } from './agent-factory';
import { agentKey, profileFingerprint } from './agent-key';
import type { ThreadCheckpointer } from './checkpointer';
import { projectNotesOf, promptContext } from './prompt-context';
import { localContext } from '../workspace';
import { unsavedWorkInstructions } from '../unsaved-work';
import { outputsInstructions } from '../outputs-sync';

/** The kinds of model an agent is given beside the chat's own. */
const MODEL_ROLES = [...HELPER_ROLES, 'build'] as const;

/** The user's standing instructions, and what a chat on a temporary computer is told about keeping its work and its files. */
function standingInstructions(deps: ServiceDeps, options: RunOptions): string {
  const temporary = options.mode === 'code' && options.threadId ? deps.unsavedWork?.(options.threadId) : undefined;
  const keepsOutputs = !!options.threadId && !!deps.outputs?.(options.threadId);

  return [deps.personal?.instructions() ?? '', temporary ? unsavedWorkInstructions(temporary.branch) : '', keepsOutputs ? outputsInstructions() : '']
    .filter(Boolean)
    .join('\n\n');
}

/** The user's own additions to the prompt and the skills. Both are part of what the agent is built from: when they change, so does the key. */
export async function personalInputs(deps: ServiceDeps, options: RunOptions, map: string): Promise<Pick<AgentParts, 'instructions' | 'skillSources'>> {
  const projectNotes = await projectNotesOf(deps.context ?? localContext, options);
  const aboutUser = deps.personal?.aboutUser?.() ?? '';
  const profile = deps.personal?.profile ? profileBlock(deps.personal.profile()) : '';
  const instructions = promptContext(options, {
    profile,
    standing: standingInstructions(deps, options),
    map,
    aboutUser,
    projectNotes
  });

  return { instructions, skillSources: (await deps.personal?.skillSources(options.workspace)) ?? [] };
}

/**
 * The models for helper work, with Orchestrator's in place of the Settings choice where the run is orchestrated. Each is used only
 * while it can be built. Summaries also need a window at least as big as the chat's, since they read all of it.
 */
export async function resolveHelpers(
  deps: ServiceDeps,
  limit: number,
  options: RunOptions
): Promise<Pick<AgentParts, 'chosen' | 'helpers' | 'hasBuilder' | 'buildFallback'>> {
  const orchestrator = options.isOrchestrated ? deps.orchestrator() : undefined;
  // Build is offered only when it is a model of its own: the same one as Design would only add a hand-over.
  const hasBuilder = !!orchestrator?.build && orchestrator.build !== options.model && !options.role;
  const chosen = {
    ...deps.helperModels(),
    ...(orchestrator ? { explore: orchestrator.explore, build: hasBuilder ? orchestrator.build : '' } : {})
  };
  const helpers: AgentParts['helpers'] = {};
  for (const role of MODEL_ROLES) {
    const id = chosen[role];
    if (!id || (role === 'quick' && deps.contextLimit(id) < limit)) {
      continue;
    }

    try {
      helpers[role] = await deps.resolveModel(id, '');
    } catch {
      // No key or unknown provider: that helper does its work on the chat's model.
    }
  }

  const buildFallback = hasBuilder && !helpers.build ? { model: orchestrator.build, fallback: options.model } : undefined;

  return { chosen, helpers, hasBuilder, buildFallback };
}

/** The reasoning effort of the chat's model. Design runs on its model's default, not the variant saved for single use. */
export const variantFor = (deps: ServiceDeps, options: RunOptions) => (options.isOrchestrated ? '' : deps.variantOf(options.model));

export function keyFor(deps: ServiceDeps, options: RunOptions, parts: AgentParts): string {
  const { limit, permission, mode, sandbox, compactNow, instructions, skillSources, chosen, helpers, hasBuilder } = parts;
  const profiles = [`lead:${options.model}:${deps.profileFor(options.model, limit).id}:${profileFingerprint(deps.profileFor(options.model, limit).settings)}`];
  const seenModels = new Set([options.model]);
  for (const role of MODEL_ROLES) {
    const model = chosen[role];
    if (!model || !helpers[role] || seenModels.has(model)) {
      continue;
    }

    seenModels.add(model);
    const profile = deps.profileFor(model, deps.contextLimit(model));
    profiles.push(`helper:${model}:${profile.id}:${profileFingerprint(profile.settings)}`);
  }

  return agentKey({
    workspace: options.workspace,
    folders: options.folders,
    readOnlyFolders: options.readOnlyFolders,
    model: options.model,
    helpers: MODEL_ROLES.map((role) => (helpers[role] ? `${chosen[role]}@${deps.contextLimit(chosen[role]!)}` : '')),
    profiles,
    hasBuilder,
    variant: variantFor(deps, options),
    vision: deps.seesImages(options.model),
    contextLimit: limit,
    permission,
    mode,
    sandbox,
    tools: parts.tools.map((tool) => tool.name),
    externalTools: parts.externalTools.map((tool) => tool.name as string),
    compactNow,
    instructions,
    skillSources,
    role: roleKey(options)
  });
}

/** What the service holds for its agents, which must outlast a rebuild of one. */
export interface KeptState {
  delegations: DelegationState;
  helperUsage: HelperUsage;
}

export function blueprintFor(
  deps: ServiceDeps,
  options: RunOptions,
  parts: AgentParts,
  { model, checkpointer, kept }: { model: BaseLanguageModel; checkpointer: ThreadCheckpointer; kept: KeptState }
): AgentBlueprint {
  const { limit, chosen, helpers } = parts;
  const helperProfile = (role: 'explore' | 'research' | 'build') =>
    helpers[role] ? deps.profileFor(chosen[role]!, deps.contextLimit(chosen[role]!)) : undefined;
  const helperLimit = (role: 'explore' | 'research' | 'build') => (helpers[role] ? deps.contextLimit(chosen[role]!) : undefined);

  return {
    workspace: options.workspace,
    hasContainerAccess: deps.hasContainerAccess,
    files: deps.files,
    context: deps.context,
    folders: options.folders,
    readOnlyFolders: options.readOnlyFolders,
    role: options.role,
    personaName: deps.personal?.profile?.().personaName,
    model,
    helpers,
    hasBuilder: parts.hasBuilder,
    // Which profile applies follows from the model and its window, both of which are in the key.
    profile: deps.profileFor(options.model, limit),
    helperProfiles: { explore: helperProfile('explore'), research: helperProfile('research'), build: helperProfile('build') },
    helperLimits: { explore: helperLimit('explore'), research: helperLimit('research'), build: helperLimit('build') },
    modelIds: modelIdsFor(options.model, chosen, helpers),
    images: { vision: deps.seesImages(options.model), inToolResults: deps.takesImagesInToolResults(options.model) },
    permission: parts.permission,
    mode: parts.mode,
    sandbox: parts.sandbox,
    contextLimit: limit,
    compactNow: parts.compactNow,
    tools: parts.tools,
    externalTools: parts.externalTools,
    allowedCommands: deps.allowedCommands,
    networkApprovals: deps.networkApprovals,
    isPlanning: deps.isPlanning,
    unsavedWork: deps.unsavedWork,
    outputs: deps.outputs,
    diagnostics: deps.diagnostics,
    snapshots: deps.snapshots,
    delegation: parts.hasBuilder ? { state: kept.delegations, snapshots: deps.snapshots } : undefined,
    instructions: parts.instructions,
    skillSources: parts.skillSources,
    checkpointer,
    spillDir: deps.spillDir,
    runBudget: deps.runBudget,
    helperUsage: kept.helperUsage,
    extension: deps.extension,
    skillDirs: deps.personal
  };
}
