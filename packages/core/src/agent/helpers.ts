// The helpers a chat's agent can hand a task to, each with the guards it runs under.
import type { BaseLanguageModel } from '@langchain/core/language_models/base';
import type { StructuredTool } from '@langchain/core/tools';
import type { AgentMiddleware } from 'langchain';
import type { ThreadMode } from '@mempengy/shared/events';
import type { AgentBlueprint } from './agent-factory';
import { ignoredArguments } from './arg-check';
import { malformedCalls } from './malformed-calls';
import { diagnosticsMiddleware } from './diagnostics-middleware';
import { generalPurposeHelper } from './general-purpose';
import { helperMeter } from './helper-usage';
import { helperSummarizer, summarizerFor } from './history-limits';
import { toolResultOrder } from './tool-results';
import type { interruptFor } from './permissions';
import { planGuard } from './plan-mode';
import { loopGuard } from './loop-guard';
import type { ModelProfile, ProfileSettings } from './profiles';
import { codeGuidanceMiddleware, RESEARCHER } from './prompts';
import { subagentSteering } from './steering';
import type { ShellNudge } from './extension';
import { staleReasoning } from './stale-reasoning';
import { BUILDER, EXPLORER, REVIEWER } from './subagents';
import { onlyTools, READ_TOOLS } from './tool-filters';

/** What every layer of middleware is built from. */
export interface Build {
  blueprint: AgentBlueprint;
  mode: ThreadMode;
  tuning: ProfileSettings;
  /** The chat's model, wrapped so its summaries stream. */
  model: BaseLanguageModel;
  /** Tool guards shared with the lead, builder, and guarded general-purpose helper, including path-scoped project guidance. */
  guards: AgentMiddleware[];
  /** The tips the app's features add for shell commands one of their tools does better. */
  nudges: ShellNudge[];
}

type Backend = Parameters<typeof summarizerFor>[1];
type InterruptOn = ReturnType<typeof interruptFor>;

export const withSuffix = (text: string, suffix: string | undefined) => (suffix ? `${text}\n\n${suffix}` : text);

/** Whether this chat's own checks may run a command in this chat without asking. */
export const mayRunChecks = ({ permission, allowedCommands }: Pick<AgentBlueprint, 'permission' | 'allowedCommands'>, threadId: string | undefined) =>
  permission !== 'ask' || !!allowedCommands?.(threadId).includes('run_checks');

/** Counts a helper's tokens towards the run's ceiling. */
const metered = ({ blueprint }: Build) => (blueprint.helperUsage ? [helperMeter(blueprint.helperUsage)] : []);

/** Edited source files are checked in the sandbox, only where the chat may run commands without asking. */
export function editDiagnostics({ blueprint, mode }: Build) {
  if (mode !== 'code' || !blueprint.diagnostics) {
    return [];
  }

  return [
    diagnosticsMiddleware({
      ...blueprint.diagnostics,
      allowed: (id) => mayRunChecks(blueprint, id)
    })
  ];
}

/**
 * A code chat's `general-purpose` helper, under the chat's own guards. It is offered whatever the model's profile lists: left out here,
 * the framework would add one without them.
 */
function guardedHelpers({ blueprint, mode, tuning, model, guards, nudges }: Build, backend: Backend, interruptOn: InterruptOn) {
  if (mode !== 'code') {
    return [];
  }

  const helper = generalPurposeHelper(model, {
    middleware: [
      ...metered({ blueprint, mode, tuning, model, guards, nudges }),
      ...guards,
      ...(blueprint.isPlanning ? [planGuard(blueprint.isPlanning)] : []),
      summarizerFor(blueprint, backend, { mode, model, limit: blueprint.contextLimit, tuning }),
      toolResultOrder(),
      subagentSteering(blueprint.modelIds?.chat),
      ...(mode === 'code' ? [codeGuidanceMiddleware()] : []),
      staleReasoning()
    ],
    ...(blueprint.skillSources.length ? { skills: blueprint.skillSources } : {}),
    interruptOn
  });

  return helper ? [helper] : [];
}

/** Orchestrator's editing helper. Helpers inherit tools but no middleware, so every guard it needs is attached here. */
function builderHelpers(build: Build, backend: Backend, tools: StructuredTool[], interruptOn: InterruptOn) {
  const { blueprint, mode, tuning, model, guards } = build;
  if (!blueprint.hasBuilder) {
    return [];
  }

  const profile = blueprint.helperProfiles?.build;
  const suffix = profile ? profile.settings.promptSuffix : tuning.promptSuffix;

  return [
    {
      name: BUILDER.name,
      description: BUILDER.description,
      systemPrompt: withSuffix(BUILDER.systemPrompt, suffix),
      tools: tools.filter((tool) => BUILDER.tools.includes(tool.name)),
      ...(blueprint.helpers?.build ? { model: blueprint.helpers.build } : {}),
      middleware: [
        ...metered(build),
        ...guards,
        onlyTools(BUILDER.tools, 'You can use'),
        malformedCalls(),
        ignoredArguments(),
        ...(blueprint.isPlanning ? [planGuard(blueprint.isPlanning)] : []),
        // A guard of its own: a shared one would count the lead's calls and the builder's together.
        loopGuard(mode, tuning.loop),
        ...editDiagnostics(build),
        helperSummarizer(blueprint, backend, { role: 'build', mode, model, tuning }),
        toolResultOrder(),
        subagentSteering(blueprint.modelIds?.build ?? blueprint.modelIds?.chat),
        codeGuidanceMiddleware(),
        staleReasoning()
      ],
      interruptOn
    }
  ];
}

/** The helpers: the researcher, and in code chats `general-purpose`, the builder and the two read-only ones. An agent with a role has none. */
export function subagentsFor(build: Build, backend: Backend, tools: StructuredTool[], interruptOn: InterruptOn) {
  const { blueprint, mode, tuning } = build;
  const offered = (name: string) => tuning.subagents?.includes(name) ?? true;
  const suffixFor = (helper?: ModelProfile) => (helper ? helper.settings.promptSuffix : tuning.promptSuffix);

  if (blueprint.role) {
    return [];
  }

  return [
    ...guardedHelpers(build, backend, interruptOn),
    ...builderHelpers(build, backend, tools, interruptOn),
    ...[
      {
        name: RESEARCHER.name,
        description: RESEARCHER.description,
        systemPrompt: withSuffix(RESEARCHER.systemPrompt, suffixFor(blueprint.helperProfiles?.research)),
        tools: tools.filter((tool) => RESEARCHER.tools().includes(tool.name)),
        ...(blueprint.helpers?.research ? { model: blueprint.helpers.research } : {}),
        // Reading only: the sub-agent would otherwise inherit the file-writing and shell tools.
        middleware: [
          ...metered(build),
          onlyTools([...RESEARCHER.tools(), ...READ_TOOLS]),
          helperSummarizer(blueprint, backend, { role: 'research', mode, model: build.model, tuning }),
          toolResultOrder(),
          subagentSteering(blueprint.modelIds?.research ?? blueprint.modelIds?.chat),
          ...(mode === 'code' ? [codeGuidanceMiddleware()] : []),
          staleReasoning()
        ],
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
            middleware: [
              ...metered(build),
              onlyTools(subagent.tools),
              helperSummarizer(blueprint, backend, { role: 'explore', mode, model: build.model, tuning }),
              toolResultOrder(),
              subagentSteering(blueprint.modelIds?.explore ?? blueprint.modelIds?.chat),
              codeGuidanceMiddleware(),
              staleReasoning()
            ],
            interruptOn
          }))
        : [])
    ].filter((subagent) => offered(subagent.name))
  ];
}
