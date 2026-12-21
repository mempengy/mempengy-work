// How much conversation a model can take, and when to compact. The library's own default (170k tokens, or 85% when
// the model reports its size) assumes a big window; gateways and local models usually report nothing.

export const DEFAULT_LIMIT = 128_000
export const OLLAMA_LIMIT = 32_000
/** The system prompt and tool definitions alone take about 7k tokens, so a smaller window leaves no room to work. */
export const MIN_LIMIT = 16_000

/** Known windows by model family, conservative where families vary. Matched against the part after "provider:". */
const FAMILIES: [RegExp, number][] = [
  [/claude/i, 200_000],
  [/gemini/i, 1_000_000],
  [/gpt-5|gpt-4\.1/i, 400_000],
  [/gpt-4o|gpt-4-turbo/i, 128_000],
  [/(^|[^a-z])o[134]([^a-z]|$)/i, 200_000],
  [/kimi|moonshot/i, 256_000],
  [/grok/i, 256_000],
  [/glm|deepseek|qwen|llama|mistral|mixtral|gemma|minimax/i, 128_000]
]

/** The model's window in tokens: the user's override, else the family table, else a cautious default. */
export function contextLimit(model: string, overrides: Record<string, number> = {}): number {
  if (overrides[model] > 0) return Math.max(overrides[model], MIN_LIMIT)
  const [provider, ...rest] = model.split(':')
  const name = rest.join(':') || provider
  for (const [re, n] of FAMILIES) if (re.test(name)) return provider === 'ollama' ? Math.min(n, OLLAMA_LIMIT) : n
  return provider === 'ollama' ? OLLAMA_LIMIT : DEFAULT_LIMIT
}

export interface Trigger {
  type: 'tokens'
  value: number
}

/**
 * Structured compaction prompt for Code chats so summarization preserves the exact facts a coding agent
 * needs to continue without re-exploring: file paths, symbol names, edits made, check status, and next steps.
 * Must keep the `{conversation}` placeholder expected by `createSummarizationMiddleware`.
 */
export const CODE_SUMMARY_PROMPT = `Summarize the coding session below so the agent can continue seamlessly without re-reading everything. Be concise, factual, and preserve exact identifiers.

Use these headings (omit any that are empty):
- **Goal & constraints**: What the user asked for, explicit requirements, and any decisions or user answers.
- **Files modified**: Exact paths created or edited, and what changed in each.
- **Key findings & files read**: Exact paths, symbol names, line numbers, and architectural facts already established.
- **Checks & verification**: Which commands or checks (typecheck, lint, tests) ran, what passed, and the exact error messages of anything still failing.
- **Next steps & open questions**: Remaining work, active plan items, and any blockers.

Do not invent paths, results, or code. Keep it compact.

Conversation:
{conversation}`

/** Compact at 75% of the window (a model's profile may say otherwise), keep the most recent ~10%, and trim old tool arguments from 60%. */
export function summarizationFor(limit: number, compactAt = 0.75) {
  const trigger: Trigger = { type: 'tokens', value: Math.floor(limit * compactAt) }
  const keep = { type: 'tokens' as const, value: Math.floor(limit * 0.1) }
  return {
    trigger: [trigger],
    keep,
    keepNow: keep,
    keepNormal: keep.value,
    truncateArgsSettings: { trigger: { type: 'tokens' as const, value: Math.floor(limit * 0.6) }, keep: { type: 'messages' as const, value: 20 }, maxLength: 2000 },
    /** The compaction trigger, held so a manual compaction can lower it for one run. */
    forced: trigger,
    normal: trigger.value,
    /** When true, manual compaction short-circuits the follow-up model reply so no tools can run. */
    skipReply: { value: false }
  }
}
