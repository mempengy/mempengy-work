import { createDeepAgent, FilesystemBackend } from 'deepagents';
import { GuardedFilesystemBackend } from './guarded-backend';
import { ProjectBackend } from './project-backend';
import { filesFor, type Workspace } from '../workspace';
import type { BaseCheckpointSaver } from '@langchain/langgraph';
import { todoListMiddleware } from 'langchain';
import type { StructuredTool } from '@langchain/core/tools';
import type { BaseLanguageModel } from '@langchain/core/language_models/base';
import { mkdirSync } from 'node:fs';
import type { PermissionMode, RunOptions, SandboxConfig, ThreadMode } from '@mempengy/shared/events';
import { PLUGIN_SKILLS_ROUTE } from '../plugins';
import { BUILTIN_SKILLS_ROUTE, USER_SKILLS_ROUTE } from '../skills';
import { interruptFor } from './permissions';
import { toolsForMode } from './modes';
import { planGuard } from './plan-mode';
import { delegationGate, type DelegationState, type FolderSnapshots } from './delegation-gate';
import { describeBash, toolNudges } from './nudges';
import { onlyTools, withoutBuilder, withoutTools } from './tool-filters';
import { ignoredArguments } from './arg-check';
import { malformedCalls } from './malformed-calls';
import { normalizedFilePaths } from './file-path-normalizer';
import { runNotes } from './run-notes';
import { summarizerFor } from './history-limits';
import { staleReasoning } from './stale-reasoning';
import { type Build, editDiagnostics, subagentsFor, withSuffix } from './helpers';
import { scopedInstructionsMiddleware } from './scoped-instructions';
import type { DiagnosticsDeps } from './diagnostics-middleware';
import type { SnapshotStore } from '../snapshots';
import { verificationMiddleware } from './verification-middleware';
import { showEditedLines } from './edit-windows';
import { steering, withSubagentSteering } from './steering';
import { dedupeReads } from './read-dedup';
import { projectDeduplicatedReads } from './read-projection';
import { KEEP_RECENT } from './clear-results';
import { loopGuard } from './loop-guard';
import { CONTRIB_GROUPS, deferTools, deferredGroupsForTools, toolGroupTools, WORK_DEFERRED, withOptionalGroups } from './tool-groups';
import { pruneScreenshots } from './screenshots';
import { RUN_LIMITS } from '@mempengy/shared/limits';
import { runBudget } from './run-budget';
import type { HelperUsage } from './helper-usage';
import { callGate } from './call-gate';
import { toolImages, type ImageSupport } from './tool-images';
import { toolResultOrder } from './tool-results';
import type { AgentExtension } from './extension';
import type { UnsavedWorkChecker } from '../unsaved-work';
import type { OutputsPublisher } from '../outputs-sync';
import { freshComputerGuard, outputsGuard } from './outputs-guard';
import { unsavedWorkGuard } from './unsaved-work-guard';
import { codeGuidanceMiddleware, codingPrompt, SKILL_SHELL_NOTE, systemPrompt, WRITE_TODOS_DESCRIPTION, WRITE_TODOS_PROMPT } from './prompts';
import type { NetworkApprovals } from './network-approvals';
import { streamSummaries } from './summaries';
import { base, type ModelProfile } from './profiles';

export interface AgentBlueprint {
  hasContainerAccess?: boolean;
  /** What the model can do with pictures from tools. */
  images?: ImageSupport;
  workspace: string;
  /** Where the file tools read and write the workspace and its added folders. The files of this machine when not given. */
  files?: Workspace['files'];
  /** What the folders say about themselves. Read from this machine's folders when not given. */
  context?: Workspace['context'];
  /** The part the agent plays: its prompt, its tools only, and no sub-agents. */
  role?: RunOptions['role'];
  /** The project's added folders, reached by their absolute paths. */
  folders?: string[];
  readOnlyFolders?: boolean;
  /** What the assistant is called. Also part of `instructions` when renamed, so the cache key covers it. */
  personaName?: string;
  /** The model, as the provider made it. */
  model: BaseLanguageModel;
  /** Models of their own for helper work. A missing one means the helper uses `model`. */
  helpers?: { explore?: BaseLanguageModel; research?: BaseLanguageModel; quick?: BaseLanguageModel; build?: BaseLanguageModel };
  /** Orchestrator offers a builder to edit on the chat's behalf. It runs on `helpers.build`, or on `model` when that is missing. */
  hasBuilder?: boolean;
  /** How the harness is tuned for `model`; `base` when not given. */
  profile?: ModelProfile;
  /** Profiles of the helpers' own models. A missing one means the helper follows `profile`. */
  helperProfiles?: { explore?: ModelProfile; research?: ModelProfile; build?: ModelProfile };
  /** Windows of the helpers' own models. A missing one means the helper has `contextLimit`. */
  helperLimits?: { explore?: number; research?: number; build?: number };
  /** The "provider:model" behind `model` and each helper that has its own, shown in a sub-agent's trace. */
  modelIds?: { chat: string; explore?: string; research?: string; build?: string };
  permission: PermissionMode;
  /** `code` drops the document and artifact tools and uses the coding prompt. Defaults to `work`. */
  mode?: ThreadMode;
  sandbox: SandboxConfig;
  /** The model's context window, in tokens. */
  contextLimit: number;
  /** For a compaction the user asked for: summarizes at once, and answers "OK" itself so no tools can run. */
  compactNow?: boolean;
  /** Tools the app provides, and those from connected servers (which always ask unless everything is allowed). */
  tools: StructuredTool[];
  externalTools: StructuredTool[];
  /** Command prefixes the user chose to always allow, for the project of a chat. */
  allowedCommands?: (threadId: string | undefined) => string[];
  networkApprovals?: NetworkApprovals;
  /** Runs checks on edited files in code chats; absent in tests. */
  diagnostics?: Pick<DiagnosticsDeps, 'exec' | 'getSandboxSettings' | 'context'>;
  /** Optional folder revisions for verification events. */
  snapshots?: Pick<SnapshotStore, 'track' | 'diff'>;
  /** Whether a chat is in plan mode right now, read on every tool call. */
  isPlanning?: (threadId: string) => boolean;
  /** Asks the computer of a chat that is temporary what it holds that is not saved; a model about to finish is sent back to save it. */
  unsavedWork?: (threadId: string) => UnsavedWorkChecker | undefined;
  /** Stores the files a chat on a temporary computer leaves in its outputs folder; a model about to finish does it, and is told of any it could not keep. */
  outputs?: (threadId: string) => OutputsPublisher | undefined;
  /** Orchestrator's hold on the editing helpers, set when the builder is offered. */
  delegation?: { state: DelegationState; snapshots?: FolderSnapshots };
  /** The user's standing instructions, project notes and memory, as they go into the prompt. */
  instructions: string;
  skillSources: string[];
  checkpointer: BaseCheckpointSaver;
  /** Where summarized history and oversized tool results are kept: app data, never the user's workspace. */
  spillDir?: string;
  /** Tokens one run may use before it asks whether to go on. Defaults to the chat type's ceiling in `RUN_LIMITS`; none for Work chats. */
  runBudget?: number;
  /** Counts the helpers' tokens towards that ceiling. */
  helperUsage?: HelperUsage;
  /** What a feature adds to every agent. */
  extension?: AgentExtension;
  /** Where the app's skills, the user's and the plugins' live, for the routes the agent reads them through. */
  skillDirs?: { builtinSkillsDir?: string; userSkillsDir?: string; pluginsDir?: string };
}

/** The ids to show for the chat's model and for each helper that resolved to one of its own. */
export function modelIdsFor(chat: string, chosen: { explore?: string; research?: string; build?: string }, helpers: AgentBlueprint['helpers']) {
  const own = (role: 'explore' | 'research' | 'build') => (helpers?.[role] ? chosen[role] : undefined);

  return { chat, explore: own('explore'), research: own('research'), build: own('build') };
}

export type BuiltAgent = { agent: ReturnType<typeof createDeepAgent>; limit: number };

const SKILL_REFUSAL = 'Skill folders under /skills/ are read-only. To change a skill, write a copy in the working folder and tell the user.';

/** Skills are read by every later chat, so the file tools must never write to them. */
const skillBackend = (rootDir: string) => new GuardedFilesystemBackend({ rootDir, virtualMode: true, readOnly: true, refusal: SKILL_REFUSAL });

/** Where the agent can read and write: the workspace, plus app-data folders it reaches through fixed routes, never by real path. */
function backendFor(blueprint: AgentBlueprint) {
  // FilesystemBackend has no built-in execute tool: the sandbox-aware one in shell-tools.ts is used instead.
  // The workspace and its added folders come from the workspace, which confines them and refuses an edit when the file changed since it was read. The routes below stay with the loop.
  const workspace = (blueprint.files ?? filesFor)({ workspace: blueprint.workspace, folders: blueprint.folders, isReadOnlyFolders: blueprint.readOnlyFolders });
  const routes: Record<string, FilesystemBackend> = {};

  if (blueprint.spillDir) {
    mkdirSync(blueprint.spillDir, { recursive: true });
    const spill = new FilesystemBackend({ rootDir: blueprint.spillDir, virtualMode: true });
    routes['/conversation_history/'] = spill;
    routes['/large_tool_results/'] = spill;
  }

  const skillRoutes: [route: string, dir: string | undefined][] = [
    [BUILTIN_SKILLS_ROUTE, blueprint.skillDirs?.builtinSkillsDir],
    [USER_SKILLS_ROUTE, blueprint.skillDirs?.userSkillsDir],
    [PLUGIN_SKILLS_ROUTE, blueprint.skillDirs?.pluginsDir]
  ];
  for (const [route, dir] of skillRoutes) {
    if (dir && blueprint.skillSources.some((source) => source.startsWith(route))) {
      routes[route] = skillBackend(dir);
    }
  }

  return Object.keys(routes).length ? new ProjectBackend(workspace, routes) : workspace;
}

/** The groups a chat starts without: the profile's list or the chat type's, and always the features'. Undefined means all of them. */
const deferredGroups = (mode: ThreadMode, tuned: readonly string[] | undefined): string[] | undefined => {
  const own = tuned ?? (mode === 'code' ? undefined : WORK_DEFERRED);

  return own && [...own, ...CONTRIB_GROUPS];
};

/** The system prompt: the chat's kind, what the user added, and what its role adds. */
function promptFor(blueprint: AgentBlueprint, tools: StructuredTool[], promptSuffix: string | undefined): string {
  const instructions = blueprint.skillSources.length
    ? [blueprint.instructions, 'A message that starts with /name, where name is one of your skills, asks you to use that skill.', SKILL_SHELL_NOTE]
        .filter(Boolean)
        .join('\n\n')
    : blueprint.instructions;
  const kindPrompt =
    blueprint.mode === 'code' ? codingPrompt(blueprint.sandbox, instructions, blueprint.personaName) : workPrompt(blueprint, tools, instructions);
  const access = blueprint.hasContainerAccess
    ? '\nFull access covers this container. File tools accept absolute container paths and resolve relative paths from the working folder. The application is protected by root ownership.'
    : '';
  const basePrompt = withSuffix(kindPrompt + access, promptSuffix);
  if (!blueprint.role) {
    return basePrompt + (blueprint.extension?.promptNoteInEveryMode?.(new Set(tools.map((tool) => tool.name))) ?? '');
  }

  return withSuffix(basePrompt, blueprint.role.prompt);
}

/** Restricts the group catalog to capabilities surviving static role, model and vision filters. */
function groupCatalogTools(blueprint: AgentBlueprint, mode: ThreadMode, tuning: ModelProfile['settings'], tools: StructuredTool[]): StructuredTool[] {
  if (mode !== 'code') {
    return tools;
  }

  const names = tools
    .filter((tool) => !blueprint.role || blueprint.role.tools.includes(tool.name))
    .filter((tool) => !tuning.excludedTools?.includes(tool.name))
    .filter((tool) => blueprint.role || !blueprint.extension?.roleOnlyTools?.names.includes(tool.name))
    .map((tool) => tool.name);
  const groups = deferredGroupsForTools(names, deferredGroups(mode, tuning.deferredGroups));
  if (!groups.length) {
    return tools.filter((tool) => tool.name !== 'use_tools');
  }

  const groupTool = toolGroupTools(groups)[0] as unknown as StructuredTool;
  return tools.map((tool) => (tool.name === 'use_tools' ? groupTool : tool));
}

function workPrompt(blueprint: AgentBlueprint, tools: StructuredTool[], instructions: string): string {
  const prompt = systemPrompt(blueprint.sandbox, instructions, blueprint.personaName);

  return blueprint.role ? prompt : prompt + (blueprint.extension?.promptNote?.(new Set(tools.map((tool) => tool.name))) ?? '');
}

/** Which tools the model sees, and what it is told when it asks for one it may not have. */
function toolVisibility({ blueprint, mode, tuning, guards }: Build) {
  const { role, extension } = blueprint;

  return [
    // Shell commands that reach other apps are turned back towards the computer tools, which ask first.
    ...guards,
    // An agent with a role sees only the tools it needs; the rest are hidden and refused.
    ...(role ? [onlyTools(role.tools)] : []),
    // A builder call left waiting on an approval when Orchestrator was turned off has no builder to run it.
    ...(mode === 'code' && !blueprint.hasBuilder ? [withoutBuilder()] : []),
    // Refuses a call whose arguments are one fragment repeated, and shortens an error that would echo them back.
    malformedCalls(),
    // Says which arguments a tool dropped because it does not declare them.
    ignoredArguments(),
    // Real, relative and ../ paths are mapped to the workspace-rooted form the file backend takes.
    normalizedFilePaths(blueprint.workspace, blueprint.folders ?? [], blueprint.context, blueprint.hasContainerAccess),
    // Code chats find things with search and find_files; the framework's grep (plain text only) and glob (no ignore rules) mislead.
    ...(mode === 'code'
      ? [
          withoutTools(
            ['grep', 'glob'],
            'Use search (a regular expression, skipping ignored folders) to look inside files and find_files to list files by name.'
          )
        ]
      : []),
    // A chat without a role does not see the tools made for one.
    ...(!role && extension?.roleOnlyTools ? [withoutTools(extension.roleOnlyTools.names, extension.roleOnlyTools.instead, 'hideRoleTools')] : []),
    // Code chats start without the document, diagram, Office and browser tools, work chats without the diagram, Office and browser ones: use_tools switches a group on.
    deferTools(deferredGroups(mode, tuning.deferredGroups)),
    // Tools this model's profile leaves out.
    ...(tuning.excludedTools?.length ? [withoutTools(tuning.excludedTools, 'Do the work with your other tools.', 'profileTools')] : [])
  ];
}

/** Tips, reminders and limits applied while the run goes on. */
function runGuards({ blueprint, mode, tuning, nudges }: Build) {
  const ceiling = blueprint.runBudget ?? tuning.runBudget ?? RUN_LIMITS[mode].tokens;

  return [
    // A short tip when bash is used for something a dedicated tool does better (reading files, git reads, finding code). Outside the plan guard, so a refusal carries it too.
    toolNudges(mode, nudges),
    // Deduplicate identical read_file calls when the earlier read is still in recent history and unchanged on disk.
    dedupeReads(tuning.keepRecent ?? KEEP_RECENT, blueprint.files),
    // Notes on the result of a call: ran unsandboxed, changed code not yet reviewed, too many lookups in a row.
    ...(mode === 'code' ? [runNotes()] : []),
    // The same call giving the same result again and again, with nothing changed: a note, then a refusal.
    loopGuard(mode, tuning.loop),
    // A feature may refuse a chat's next model call.
    ...(blueprint.extension?.refusalFor ? [callGate(blueprint.extension.refusalFor)] : []),
    // A long run asks before it goes past its token ceiling.
    ...(ceiling ? [runBudget(ceiling, blueprint.helperUsage)] : []),
    // Messages the user sent mid-run join the conversation between steps.
    steering()
  ];
}

/** The plan, and the checks a code chat runs on what it does. */
function workChecks(build: Build) {
  const { blueprint, mode } = build;

  return [
    // createDeepAgent does not add this itself (deepagents 1.17.3 only does for Codex profiles), so write_todos needs it here.
    todoListMiddleware({ toolDescription: WRITE_TODOS_DESCRIPTION, systemPrompt: WRITE_TODOS_PROMPT }),
    // Code chats can be put in plan mode: the guard refuses changes while the chat's flag is on.
    ...(mode === 'code' && blueprint.isPlanning ? [planGuard(blueprint.isPlanning)] : []),
    ...(blueprint.delegation ? [delegationGate(blueprint, blueprint.delegation)] : []),
    ...editDiagnostics(build)
  ];
}

/** What keeps the history the model reads within its window. */
function historyLimits(build: Build, backend: ReturnType<typeof backendFor>) {
  const { blueprint, tuning, model } = build;
  const summarizer = summarizerFor(build.blueprint, backend, { mode: build.mode, model, limit: blueprint.contextLimit, tuning, isNow: blueprint.compactNow });

  return [
    // Same name as the built-in one, so this replaces it with limits that fit the model, here and in the `general-purpose` the
    // framework adds to a Work chat, which also gets its steering this way.
    withSubagentSteering(summarizer, blueprint.modelIds?.chat),
    // Screenshots are large and soon stale: only the newest few are sent.
    pruneScreenshots(),
    // The API refuses a call whose answers do not directly follow it: put them there, whatever the history holds.
    toolResultOrder(),
    // Last, so it works on exactly what is about to be sent.
    ...(blueprint.images ? [toolImages(blueprint.images)] : [])
  ];
}

/** What a feature adds to the agent, and what a code chat adds to itself: instructions in the folders, verification, edited lines, saving work. */
function featureGuards(blueprint: AgentBlueprint, mode: ThreadMode, toolNames: Set<string>) {
  return [
    ...(blueprint.extension?.middleware?.(toolNames) ?? []),
    ...(mode === 'code'
      ? [scopedInstructionsMiddleware(blueprint.isPlanning, blueprint.context), verificationMiddleware(blueprint.snapshots), showEditedLines(blueprint.files)]
      : []),
    // A chat on a temporary computer is sent back to commit and push before it finishes.
    ...(mode === 'code' && blueprint.unsavedWork ? [unsavedWorkGuard(blueprint.unsavedWork)] : []),
    ...(blueprint.outputs ? [freshComputerGuard(blueprint.outputs, mode === 'code'), outputsGuard(blueprint.outputs)] : [])
  ];
}

/** Builds the deep agent for one set of inputs: its files, tools, planning, summarizing, researcher and permissions. */
export function buildAgent(blueprint: AgentBlueprint): BuiltAgent {
  const backend = backendFor(blueprint);
  const mode = blueprint.mode ?? 'work';
  const tuning = (blueprint.profile ?? base).settings;
  const offeredTools = describeBash(mode, withOptionalGroups(toolsForMode(mode, blueprint.tools), !!blueprint.images?.vision));
  const tools = groupCatalogTools({ ...blueprint, mode }, mode, tuning, offeredTools);
  const model = streamSummaries(blueprint.model);
  const toolNames = new Set(tools.map((tool) => tool.name));
  const guards = featureGuards(blueprint, mode, toolNames);
  const nudges = blueprint.extension?.nudges?.(toolNames) ?? [];
  const build: Build = { blueprint, mode, tuning, model, guards, nudges };
  const interruptOn = interruptFor(blueprint.permission, {
    external: blueprint.externalTools.map((tool) => tool.name),
    sandbox: blueprint.sandbox,
    allowed: blueprint.allowedCommands,
    networkApprovals: blueprint.networkApprovals,
    awaitsAnswer: blueprint.extension?.awaitsAnswer,
    chat: mode,
    isPlanning: blueprint.isPlanning,
    offered: new Set(tools.map((tool) => tool.name)),
    isSureToFail: blueprint.extension?.isSureToFail
  });
  const subagents = subagentsFor(build, backend, tools, interruptOn);
  const agent = createDeepAgent({
    model,
    backend,
    // Declarative path rules for the file tools, in every permission mode, including `auto`. They do not cover bash.
    permissions: [
      {
        operations: ['write'],
        paths: ['/.git/**', ...(blueprint.folders ?? []).map((folder) => `${folder.replace(/[*?[\]{}()!+@|\\]/g, '\\$&')}/.git/**`)],
        mode: 'deny'
      }
    ],
    checkpointer: blueprint.checkpointer,
    middleware: [
      ...toolVisibility(build),
      ...runGuards(build),
      ...workChecks(build),
      ...historyLimits(build, backend),
      ...(mode === 'code' ? [codeGuidanceMiddleware(subagents.map((subagent) => subagent.name)), projectDeduplicatedReads()] : []),
      // Last of those that change what is sent, so it sees exactly what the model reads.
      staleReasoning()
    ],
    ...(blueprint.skillSources.length ? { skills: blueprint.skillSources } : {}),
    tools: [...tools, ...blueprint.externalTools],
    subagents,
    interruptOn,
    systemPrompt: promptFor({ ...blueprint, mode }, tools, tuning.promptSuffix)
  });

  return { agent, limit: blueprint.contextLimit };
}
