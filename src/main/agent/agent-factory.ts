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
import { CONSULT_TOOLS, MEMBER_RULES, MEMBER_RULES_OPEN, MEMBER_TOOLS } from '../../shared/huddle/hats';
import { DEFAULT_PERSONA } from '../../shared/ipc';
import { PLUGIN_SKILLS_ROUTE } from '../plugins';
import { USER_SKILLS_ROUTE } from '../skills';
import { CODE_SUMMARY_PROMPT, summarizationFor } from './context';
import { interruptFor } from './permissions';
import { toolsForMode } from './modes';
import { planGuard } from './plan-mode';
import { toolNudges } from './nudges';
import { EXPLORER, REVIEWER } from './subagents';
import { onlyTools, READ_TOOLS, withoutTools } from './tool-filters';
import { ignoredArguments } from './arg-check';
import { runNotes } from './run-notes';
import { steering } from './steering';
import { clearOldResults, clearThreshold, KEEP_RECENT, STEP } from './clear-results';
import { dedupeReads } from './read-dedup';
import { loopGuard } from './loop-guard';
import { CONTRIB_GROUPS, deferTools, GROUP_NAMES, TOOL_GROUPS, toolGroupTools, WORK_DEFERRED } from './tool-groups';
import { pruneScreenshots } from './screenshots';
import { RUN_LIMITS } from '../../shared/limits';
import { runBudget } from './run-budget';
import { callGate } from './call-gate';
import { diagnosticsMiddleware, type DiagnosticsDeps } from './diagnostics-middleware';
import { toolImages, type ImageSupport } from './tool-images';
import { codingPrompt, HATCH_NOTE, HUDDLE_NOTE, RESEARCHER, systemPrompt } from './prompts';
import { streamSummaries } from './summaries';
import { base, type ModelProfile, type ProfileSettings } from './profiles';

export interface AgentBlueprint {
  /** What the model can do with pictures from tools. */
  images?: ImageSupport;
  workspace: string;
  /** A huddle member: its hat's rules and prompt, the member tools only, and no sub-agents. */
  hat?: RunOptions['hat'];
  openRules?: boolean;
  /** A member answering a follow-up after its Huddle session closed: only the tools that read. */
  readOnly?: boolean;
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
  /** Whether a chat's next model call is refused (a huddle that used its budget). */
  callRefused?: (threadId: string) => boolean;
  /** Where user skills and plugins live, for the routes the agent reads them through. */
  userSkillsDir?: string;
  pluginsDir?: string;
}

export type BuiltAgent = { agent: ReturnType<typeof createDeepAgent>; limit: number };

/** The skills list gives paths only the file tools understand; this says where the same files are for the shell. */
const SKILL_SHELL_NOTE =
  'Skill paths that start with /skills/ work only in the file tools. In bash and bash_start, replace the leading /skills/ with "$PENGY_SKILLS/" and keep the double quotes, because the real folder has spaces: /skills/user/x/scripts/a.py becomes "$PENGY_SKILLS/user/x/scripts/a.py". That copy is read-only, so stay in the working folder and call scripts by their full path, also where a skill writes a path relative to its own folder. For skills under /.pengy/skills/, drop the leading slash.';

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

  if (blueprint.userSkillsDir && blueprint.skillSources.some((source) => source.startsWith(USER_SKILLS_ROUTE))) {
    routes[USER_SKILLS_ROUTE] = new FilesystemBackend({ rootDir: blueprint.userSkillsDir, virtualMode: true });
  }

  if (blueprint.pluginsDir && blueprint.skillSources.some((source) => source.startsWith(PLUGIN_SKILLS_ROUTE))) {
    routes[PLUGIN_SKILLS_ROUTE] = new FilesystemBackend({ rootDir: blueprint.pluginsDir, virtualMode: true });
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

/**
 * The computer tools need a model that can see. Optional groups (computer use, and those of `contrib/` features) are offered by
 * `use_tools` only in a build that has their tools.
 */
function withOptionalGroups<TTool extends { name: string }>(all: TTool[], vision: boolean): TTool[] {
  const tools = vision ? all : all.filter((tool) => !tool.name.startsWith('computer_'));
  const offered = new Set(tools.map((tool) => tool.name));
  const extra = Object.keys(TOOL_GROUPS).filter((group) => TOOL_GROUPS[group].optional && TOOL_GROUPS[group].tools.some((toolName) => offered.has(toolName)));
  if (!extra.length) {
    return tools;
  }

  return tools.map((tool) => (tool.name === 'use_tools' ? (toolGroupTools([...GROUP_NAMES, ...extra])[0] as unknown as TTool) : tool));
}

/** The groups a chat starts without: the profile's list or the chat type's, and always the features'. Undefined means all of them. */
const deferredGroups = (mode: ThreadMode, tuned: readonly string[] | undefined): string[] | undefined => {
  const own = tuned ?? (mode === 'code' ? undefined : WORK_DEFERRED);

  return own && [...own, ...CONTRIB_GROUPS];
};

const withSuffix = (text: string, suffix: string | undefined) => (suffix ? `${text}\n\n${suffix}` : text);

/** The system prompt: the chat's kind, what the user added, and a huddle member's rules. */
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
  if (!blueprint.hat) {
    return basePrompt;
  }

  // A member's prompt is the chat's prompt, then the rules every member gets, then its hat.
  const rules = blueprint.openRules ? MEMBER_RULES_OPEN : MEMBER_RULES;

  return `${basePrompt}\n\n${rules.replace('{persona}', blueprint.personaName || DEFAULT_PERSONA)}\n\n${blueprint.hat.prompt}`;
}

function workPrompt(blueprint: AgentBlueprint, tools: StructuredTool[], instructions: string): string {
  const prompt = systemPrompt(blueprint.sandbox, instructions, blueprint.personaName);
  if (blueprint.hat) {
    return prompt;
  }

  return prompt + HUDDLE_NOTE + (tools.some((tool) => tool.name === 'huddle_hatch') ? HATCH_NOTE : '');
}

/** What every layer of middleware is built from. */
interface Build {
  blueprint: AgentBlueprint;
  mode: ThreadMode;
  tuning: ProfileSettings;
  /** The chat's model, wrapped so its summaries stream. */
  model: BaseLanguageModel;
}

/** Which tools the model sees, and what it is told when it asks for one it may not have. */
function toolVisibility({ blueprint, mode, tuning }: Build) {
  return [
    // A member sees only the tools its role needs; the rest are hidden and refused.
    ...(blueprint.hat ? [onlyTools(blueprint.readOnly ? CONSULT_TOOLS : MEMBER_TOOLS)] : []),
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
    // Only a huddle member posts and replies; a chat that is not in a huddle does not see those tools.
    ...(blueprint.hat
      ? []
      : [
          withoutTools(
            ['huddle_post', 'huddle_ask', 'huddle_reply', 'huddle_done', 'huddle_suggest'],
            'Only the members of a Huddle session post, ask and reply in it.',
            'hideMemberTools'
          )
        ]),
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
    // A short tip when bash is used for something a dedicated tool does better (git reads, finding code). Outside the plan guard, so a refusal carries it too.
    ...(mode === 'code' ? [toolNudges()] : []),
    // Deduplicate identical read_file calls when the earlier read is still in recent history and unchanged on disk.
    dedupeReads(),
    // Notes on the result of a call: ran unsandboxed, changed code not yet reviewed, too many lookups in a row.
    ...(mode === 'code' ? [runNotes()] : []),
    // The same call giving the same result again and again, with nothing changed: a note, then a refusal.
    loopGuard(mode, tuning.loop),
    // A huddle that used its budget makes no more calls, wherever its runs are.
    ...(blueprint.callRefused ? [callGate(blueprint.callRefused)] : []),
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
    // Same name as the built-in one, so this replaces it with limits that fit the model.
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
    // Screenshots are large and soon stale: only the newest few are sent.
    pruneScreenshots(),
    // Last, so it works on exactly what is about to be sent.
    ...(blueprint.images ? [toolImages(blueprint.images)] : [])
  ];
}

/** The researcher, and in code chats the two read-only helpers. A huddle member has none. */
function subagentsFor({ blueprint, mode, tuning }: Build, tools: StructuredTool[], interruptOn: ReturnType<typeof interruptFor>) {
  const offered = (name: string) => tuning.subagents?.includes(name) ?? true;
  const suffixFor = (helper?: ModelProfile) => (helper ? helper.settings.promptSuffix : tuning.promptSuffix);

  return blueprint.hat
    ? []
    : [
        {
          name: RESEARCHER.name,
          description: RESEARCHER.description,
          systemPrompt: withSuffix(RESEARCHER.systemPrompt, suffixFor(blueprint.helperProfiles?.research)),
          tools: tools.filter((tool) => RESEARCHER.tools.includes(tool.name)),
          ...(blueprint.helpers?.research ? { model: blueprint.helpers.research } : {}),
          // Reading only: the sub-agent would otherwise inherit the file-writing and shell tools.
          middleware: [onlyTools([...RESEARCHER.tools, ...READ_TOOLS])],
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
              middleware: [onlyTools(subagent.tools)],
              interruptOn
            }))
          : [])
      ].filter((subagent) => offered(subagent.name));
}

/** Builds the deep agent for one set of inputs: its files, tools, planning, summarizing, researcher and permissions. */
export function buildAgent(blueprint: AgentBlueprint): BuiltAgent {
  const backend = backendFor(blueprint);
  const mode = blueprint.mode ?? 'work';
  const tools = withOptionalGroups(toolsForMode(mode, blueprint.tools), !!blueprint.images?.vision);
  const tuning = (blueprint.profile ?? base).settings;
  const model = streamSummaries(blueprint.model);
  const build: Build = { blueprint, mode, tuning, model };
  const interruptOn = interruptFor(blueprint.permission, {
    external: blueprint.externalTools.map((tool) => tool.name),
    sandbox: blueprint.sandbox,
    allowed: blueprint.allowedCommands,
    chat: mode,
    isPlanning: blueprint.isPlanning,
    computer: tools.some((tool) => tool.name.startsWith('computer_'))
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
