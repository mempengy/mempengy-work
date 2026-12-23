import { createDeepAgent, createSummarizationMiddleware, FilesystemBackend } from 'deepagents';
import { AIMessage } from '@langchain/core/messages';
import { GuardedFilesystemBackend } from './guarded-backend';
import { ProjectBackend } from './project-backend';
import type { BaseCheckpointSaver } from '@langchain/langgraph';
import { todoListMiddleware, countTokensApproximately } from 'langchain';
import type { StructuredTool } from '@langchain/core/tools';
import type { BaseLanguageModel } from '@langchain/core/language_models/base';
import { mkdirSync } from 'node:fs';
import type { PermissionMode, RunOptions, SandboxConfig, ThreadMode } from '../../shared/events';
import { PLUGIN_SKILLS_ROUTE } from '../plugins';
import { BUILTIN_SKILLS_ROUTE, USER_SKILLS_ROUTE } from '../skills';
import { CODE_SUMMARY_PROMPT, summarizationFor } from './context';
import { interruptFor } from './permissions';
import { shellGuard } from '../computer/shell-guard';
import type { ComputerAccess } from '../computer/access';
import { REQUEST_ACCESS } from '../../shared/computer';
import { toolsForMode } from './modes';
import { planGuard } from './plan-mode';
import { describeBash, toolNudges } from './nudges';
import { EXPLORER, REVIEWER } from './subagents';
import { onlyTools, READ_TOOLS, withoutTools } from './tool-filters';
import { ignoredArguments } from './arg-check';
import { runNotes } from './run-notes';
import { steering, subagentSteering, withSubagentSteering } from './steering';
import { clearOldResults, clearThreshold, KEEP_RECENT, STEP } from './clear-results';
import { dedupeReads } from './read-dedup';
import { loopGuard } from './loop-guard';
import { CONTRIB_GROUPS, deferTools, WORK_DEFERRED, withOptionalGroups } from './tool-groups';
import { pruneScreenshots } from './screenshots';
import { RUN_LIMITS } from '../../shared/limits';
import { runBudget } from './run-budget';
import { callGate } from './call-gate';
import { diagnosticsMiddleware, type DiagnosticsDeps } from './diagnostics-middleware';
import { toolImages, type ImageSupport } from './tool-images';
import type { AgentExtension } from './extension';
import { codingPrompt, COMPUTER_NOTE, RESEARCHER, SKILL_SHELL_NOTE, systemPrompt } from './prompts';
import type { NetworkApprovals } from './network-approvals';
import { streamSummaries } from './summaries';
import { base, type ModelProfile, type ProfileSettings } from './profiles';

export interface AgentBlueprint {
  /** What the model can do with pictures from tools. */
  images?: ImageSupport;
  workspace: string;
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
  helpers?: { explore?: BaseLanguageModel; research?: BaseLanguageModel; quick?: BaseLanguageModel };
  /** How the harness is tuned for `model`; `base` when not given. */
  profile?: ModelProfile;
  /** Profiles of the helpers' own models. A missing one means the helper follows `profile`. */
  helperProfiles?: { explore?: ModelProfile; research?: ModelProfile };
  /** The "provider:model" behind `model` and each helper that has its own, shown in a sub-agent's trace. */
  modelIds?: { chat: string; explore?: string; research?: string };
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
  computerAccess?: ComputerAccess;
  /** Runs checks on edited files in code chats; absent in tests. */
  diagnostics?: Pick<DiagnosticsDeps, 'sandboxManager' | 'getSandboxSettings'>;
  /** Whether a chat is in plan mode right now, read on every tool call. */
  isPlanning?: (threadId: string) => boolean;
  /** The user's standing instructions, project notes and memory, as they go into the prompt. */
  instructions: string;
  skillSources: string[];
  checkpointer: BaseCheckpointSaver;
  /** Where summarized history and oversized tool results are kept: app data, never the user's workspace. */
  spillDir?: string;
  /** Tokens one run may use before it asks whether to go on. Defaults to the chat type's ceiling in `RUN_LIMITS`; none for Work chats. */
  runBudget?: number;
  /** What a feature adds to every agent. */
  extension?: AgentExtension;
  /** Where the app's skills, the user's and the plugins' live, for the routes the agent reads them through. */
  skillDirs?: { builtinSkillsDir?: string; userSkillsDir?: string; pluginsDir?: string };
}

/** The ids to show for the chat's model and for each helper that resolved to one of its own. */
export function modelIdsFor(chat: string, chosen: { explore?: string; research?: string }, helpers: AgentBlueprint['helpers']) {
  return { chat, explore: helpers?.explore ? chosen.explore : undefined, research: helpers?.research ? chosen.research : undefined };
}

export type BuiltAgent = { agent: ReturnType<typeof createDeepAgent>; limit: number };

const SKILL_REFUSAL = 'Skill folders under /skills/ are read-only. To change a skill, write a copy in the working folder and tell the user.';

/** Skills are read by every later chat, so the file tools must never write to them. */
const skillBackend = (rootDir: string) => new GuardedFilesystemBackend({ rootDir, virtualMode: true, readOnly: true, refusal: SKILL_REFUSAL });

/** Where the agent can read and write: the workspace, plus app-data folders it reaches through fixed routes, never by real path. */
function backendFor(blueprint: AgentBlueprint) {
  // FilesystemBackend has no built-in execute tool: the sandbox-aware one in shell-tools.ts is used instead.
  const workspace = new GuardedFilesystemBackend({ rootDir: blueprint.workspace, virtualMode: true }); // file tools confined to the workspace; edits refused when the file changed since it was read
  const routes: Record<string, FilesystemBackend> = {};
  // Each added folder is mounted at its own absolute path, so the file tools and the shell name a file the same way.
  for (const dir of blueprint.folders ?? []) {
    routes[`${dir}/`] = new GuardedFilesystemBackend({ rootDir: dir, virtualMode: true, readOnly: blueprint.readOnlyFolders });
  }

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

/**
 * The summarizer, with old tool results cleared first. It sits in the summarizer's own place in the stack, so what it measures against
 * its trigger is the history after clearing: most long runs then never need a summary, and one that does has less to read.
 */
function withClearedResults<TMiddleware extends { wrapModelCall?: (request: never, handler: never) => unknown }>(
  summarization: TMiddleware,
  limit: number,
  tuning: ProfileSettings,
  skipReply = false
): TMiddleware {
  const inner = summarization.wrapModelCall as ((request: unknown, handler: unknown) => unknown) | undefined;
  if (!inner) {
    return summarization;
  }

  return {
    ...summarization,
    wrapModelCall: (request: { messages?: Parameters<typeof clearOldResults>[0] }, handler: unknown) => {
      const nextHandler = skipReply
        ? async (req: { messages?: unknown[] }) => {
            const input = countTokensApproximately((req?.messages ?? []) as never);

            return new AIMessage({ content: 'OK', usage_metadata: { input_tokens: input, output_tokens: 1, total_tokens: input + 1 } });
          }
        : handler;
      const messages = request.messages ?? [];
      const keep = tuning.keepRecent ?? KEEP_RECENT;
      if (messages.length > keep + STEP && countTokensApproximately(messages as never) >= clearThreshold(limit, tuning.clearAt, tuning.clearMax)) {
        const cleared = clearOldResults(messages, keep);
        if (cleared !== messages) {
          return inner.call(summarization, { ...request, messages: cleared }, nextHandler);
        }
      }

      return inner.call(summarization, request, nextHandler);
    }
  };
}

/** The groups a chat starts without: the profile's list or the chat type's, and always the features'. Undefined means all of them. */
const deferredGroups = (mode: ThreadMode, tuned: readonly string[] | undefined): string[] | undefined => {
  const own = tuned ?? (mode === 'code' ? undefined : WORK_DEFERRED);

  return own && [...own, ...CONTRIB_GROUPS];
};

const withSuffix = (text: string, suffix: string | undefined) => (suffix ? `${text}\n\n${suffix}` : text);

/** The system prompt: the chat's kind, what the user added, and what its role adds. */
function promptFor(blueprint: AgentBlueprint, tools: StructuredTool[], promptSuffix: string | undefined): string {
  const instructions = blueprint.skillSources.length
    ? [blueprint.instructions, 'A message that starts with /name, where name is one of your skills, asks you to use that skill.', SKILL_SHELL_NOTE]
        .filter(Boolean)
        .join('\n\n')
    : blueprint.instructions;
  const basePrompt = withSuffix(
    blueprint.mode === 'code' ? codingPrompt(blueprint.sandbox, instructions, blueprint.personaName) : workPrompt(blueprint, tools, instructions),
    promptSuffix
  );
  if (!blueprint.role) {
    return tools.some((tool) => tool.name === REQUEST_ACCESS) ? `${basePrompt}\n\n${COMPUTER_NOTE}` : basePrompt;
  }

  return withSuffix(basePrompt, blueprint.role.prompt);
}

function workPrompt(blueprint: AgentBlueprint, tools: StructuredTool[], instructions: string): string {
  const prompt = systemPrompt(blueprint.sandbox, instructions, blueprint.personaName);

  return blueprint.role ? prompt : prompt + (blueprint.extension?.promptNote?.(new Set(tools.map((tool) => tool.name))) ?? '');
}

/** What every layer of middleware is built from. */
interface Build {
  blueprint: AgentBlueprint;
  mode: ThreadMode;
  tuning: ProfileSettings;
  /** The chat's model, wrapped so its summaries stream. */
  model: BaseLanguageModel;
  /** This build offers the computer tools. */
  hasComputer: boolean;
}

/** Which tools the model sees, and what it is told when it asks for one it may not have. */
function toolVisibility({ blueprint, mode, tuning, hasComputer }: Build) {
  const { role, extension } = blueprint;

  return [
    // Shell commands that reach other apps are turned back towards the computer tools, which ask first.
    ...(hasComputer ? [shellGuard()] : []),
    // An agent with a role sees only the tools it needs; the rest are hidden and refused.
    ...(role ? [onlyTools(role.tools)] : []),
    // Says which arguments a tool dropped because it does not declare them.
    ignoredArguments(),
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
function runGuards({ blueprint, mode, tuning }: Build) {
  const ceiling = blueprint.runBudget ?? tuning.runBudget ?? RUN_LIMITS[mode].tokens;

  return [
    // A short tip when bash is used for something a dedicated tool does better (reading files, git reads, finding code). Outside the plan guard, so a refusal carries it too.
    toolNudges(mode),
    // Deduplicate identical read_file calls when the earlier read is still in recent history and unchanged on disk.
    dedupeReads(),
    // Notes on the result of a call: ran unsandboxed, changed code not yet reviewed, too many lookups in a row.
    ...(mode === 'code' ? [runNotes()] : []),
    // The same call giving the same result again and again, with nothing changed: a note, then a refusal.
    loopGuard(mode, tuning.loop),
    // A feature may refuse a chat's next model call.
    ...(blueprint.extension?.refusalFor ? [callGate(blueprint.extension.refusalFor)] : []),
    // A long run asks before it goes past its token ceiling.
    ...(ceiling ? [runBudget(ceiling)] : []),
    // Messages the user sent mid-run join the conversation between steps.
    steering()
  ];
}

/** The plan, and the checks a code chat runs on what it does. */
function workChecks({ blueprint, mode }: Build) {
  return [
    // createDeepAgent does not add this itself (deepagents 1.17.3 only does for Codex profiles), so write_todos needs it here.
    todoListMiddleware(),
    // Code chats can be put in plan mode: the guard refuses changes while the chat's flag is on.
    ...(mode === 'code' && blueprint.isPlanning ? [planGuard(blueprint.isPlanning)] : []),
    // Edited source files are checked in the sandbox, only where the chat may run commands without asking.
    ...(mode === 'code' && blueprint.diagnostics
      ? [
          diagnosticsMiddleware({
            ...blueprint.diagnostics,
            allowed: (id) => blueprint.permission !== 'ask' || !!blueprint.allowedCommands?.(id).includes('run_checks')
          })
        ]
      : [])
  ];
}

/** What keeps the history the model reads within its window. */
function historyLimits({ blueprint, mode, tuning, model }: Build, backend: ReturnType<typeof backendFor>) {
  const compaction = summarizationFor(blueprint.contextLimit, tuning.compactAt, blueprint.compactNow);

  return [
    // Same name as the built-in one, so this replaces it with limits that fit the model, here and in `general-purpose`, which
    // also gets its steering this way.
    withSubagentSteering(
      withClearedResults(
        createSummarizationMiddleware({
          model: blueprint.helpers?.quick ? streamSummaries(blueprint.helpers.quick) : model,
          backend,
          trigger: compaction.trigger,
          keep: compaction.keep,
          truncateArgsSettings: compaction.truncateArgsSettings,
          ...(mode === 'code' ? { summaryPrompt: CODE_SUMMARY_PROMPT } : {})
        }),
        blueprint.contextLimit,
        tuning,
        blueprint.compactNow
      ),
      blueprint.modelIds?.chat
    ),
    // Screenshots are large and soon stale: only the newest few are sent.
    pruneScreenshots(),
    // Last, so it works on exactly what is about to be sent.
    ...(blueprint.images ? [toolImages(blueprint.images)] : [])
  ];
}

/** The researcher, and in code chats the two read-only helpers. An agent with a role has none. */
function subagentsFor({ blueprint, mode, tuning }: Build, tools: StructuredTool[], interruptOn: ReturnType<typeof interruptFor>) {
  const offered = (name: string) => tuning.subagents?.includes(name) ?? true;
  const suffixFor = (helper?: ModelProfile) => (helper ? helper.settings.promptSuffix : tuning.promptSuffix);

  return blueprint.role
    ? []
    : [
        {
          name: RESEARCHER.name,
          description: RESEARCHER.description,
          systemPrompt: withSuffix(RESEARCHER.systemPrompt, suffixFor(blueprint.helperProfiles?.research)),
          tools: tools.filter((tool) => RESEARCHER.tools.includes(tool.name)),
          ...(blueprint.helpers?.research ? { model: blueprint.helpers.research } : {}),
          // Reading only: the sub-agent would otherwise inherit the file-writing and shell tools.
          middleware: [onlyTools([...RESEARCHER.tools, ...READ_TOOLS]), subagentSteering(blueprint.modelIds?.research ?? blueprint.modelIds?.chat)],
          interruptOn
        },
        // Code chats also get two helpers that only read: one to answer questions about the code, one to review a change.
        ...(mode === 'code'
          ? [EXPLORER, REVIEWER].map((subagent) => ({
              name: subagent.name,
              description: subagent.description,
              systemPrompt: withSuffix(subagent.systemPrompt, suffixFor(blueprint.helperProfiles?.explore)),
              tools: tools.filter((tool) => subagent.tools.includes(tool.name)),
              ...(blueprint.helpers?.explore ? { model: blueprint.helpers.explore } : {}),
              middleware: [onlyTools(subagent.tools), subagentSteering(blueprint.modelIds?.explore ?? blueprint.modelIds?.chat)],
              interruptOn
            }))
          : [])
      ].filter((subagent) => offered(subagent.name));
}

/** Builds the deep agent for one set of inputs: its files, tools, planning, summarizing, researcher and permissions. */
export function buildAgent(blueprint: AgentBlueprint): BuiltAgent {
  const backend = backendFor(blueprint);
  const mode = blueprint.mode ?? 'work';
  const tools = describeBash(mode, withOptionalGroups(toolsForMode(mode, blueprint.tools), !!blueprint.images?.vision));
  const tuning = (blueprint.profile ?? base).settings;
  const model = streamSummaries(blueprint.model);
  const hasComputer = tools.some((tool) => tool.name === REQUEST_ACCESS);
  const build: Build = { blueprint, mode, tuning, model, hasComputer };
  const interruptOn = interruptFor(blueprint.permission, {
    external: blueprint.externalTools.map((tool) => tool.name),
    sandbox: blueprint.sandbox,
    allowed: blueprint.allowedCommands,
    networkApprovals: blueprint.networkApprovals,
    computerAccess: blueprint.computerAccess,
    chat: mode,
    isPlanning: blueprint.isPlanning,
    computer: hasComputer,
    isSureToFail: blueprint.extension?.isSureToFail
  });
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
    middleware: [...toolVisibility(build), ...runGuards(build), ...workChecks(build), ...historyLimits(build, backend)],
    ...(blueprint.skillSources.length ? { skills: blueprint.skillSources } : {}),
    tools: [...tools, ...blueprint.externalTools],
    subagents: subagentsFor(build, tools, interruptOn),
    interruptOn,
    systemPrompt: promptFor({ ...blueprint, mode }, tools, tuning.promptSuffix)
  });

  return { agent, limit: blueprint.contextLimit };
}
