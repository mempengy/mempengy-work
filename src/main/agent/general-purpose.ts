import { GENERAL_PURPOSE_SUBAGENT, getHarnessProfile, type SubAgent } from 'deepagents';
import type { BaseLanguageModel } from '@langchain/core/language_models/base';

/** The names the framework looks a model's profile up under, by the model's class. */
const PROVIDERS: Record<string, string> = { ChatAnthropic: 'anthropic', ChatOpenAI: 'openai', ChatGoogleGenerativeAI: 'google' };

/** What the framework tunes for this model, found the way the framework finds it (deepagents 1.17.3 does not export that lookup). */
function harnessProfileOf(model: BaseLanguageModel) {
  const { getName, model_name, modelName } = model as { getName?: () => string; model_name?: string; modelName?: string };
  const provider = PROVIDERS[getName?.call(model) ?? ''];
  const id = model_name ?? modelName;
  let key: string | undefined;
  if (id?.includes(':')) {
    key = id;
  } else if (provider && id) {
    key = `${provider}:${id}`;
  }

  return (key ? getHarnessProfile(key) : undefined) ?? (provider ? getHarnessProfile(provider) : undefined);
}

/**
 * Shorter than the framework's, which also told the model to hand it searches: in a code chat those go to the explorer.
 */
const GENERAL_PURPOSE_DESCRIPTION =
  'Has all your tools. Use it for a self-contained, multi-step task whose work would fill your own context; for questions about the code, use the explorer.';

/**
 * The framework's `general-purpose` sub-agent, defined here so that it can be given middleware: the one the framework adds by itself
 * takes none of the chat's, so plan mode did not reach it. It keeps the chat's model and tools, which a sub-agent inherits when it
 * names none. Undefined when the model's profile turns the sub-agent off.
 */
export function generalPurposeHelper(model: BaseLanguageModel, own: Pick<SubAgent, 'middleware' | 'skills' | 'interruptOn'>): SubAgent | undefined {
  const profile = harnessProfileOf(model);
  const tuned = profile?.generalPurposeSubagent;
  if (tuned?.enabled === false) {
    return undefined;
  }

  const prompt = profile?.baseSystemPrompt ?? GENERAL_PURPOSE_SUBAGENT.systemPrompt;

  return {
    ...GENERAL_PURPOSE_SUBAGENT,
    description: tuned?.description ?? GENERAL_PURPOSE_DESCRIPTION,
    systemPrompt: tuned?.systemPrompt ?? [prompt, profile?.systemPromptSuffix].filter(Boolean).join('\n\n'),
    ...own
  };
}
