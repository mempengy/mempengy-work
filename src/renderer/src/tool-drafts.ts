import { signal } from '@preact/signals'

/** The tool call each chat's model is writing right now, before it starts. A long one takes minutes and has no block until it is whole. */
export const toolDrafts = signal<Record<string, { name: string; chars: number }>>({})

export function setToolDraft(threadId: string, draft: { name: string; chars: number } | null) {
  const cur = toolDrafts.value
  if (!draft && !(threadId in cur)) return
  const next = { ...cur }
  if (draft) next[threadId] = draft
  else delete next[threadId]
  toolDrafts.value = next
}

/** A rough token count for text streamed so far: about four characters each. The provider reports real counts only when a call ends. */
export const approxTokens = (chars: number) => Math.round(chars / 4)

export const tokensLabel = (chars: number) => { const n = approxTokens(chars); return `~${n >= 1000 ? `${(n / 1000).toFixed(1)}k` : n} tokens` }

const size = (chars: number) => (chars >= 1000 ? `${(chars / 1000).toFixed(1)}k characters` : `${chars} characters`)

/** "Writing artifact edit · 12.4k characters" for the thinking row, or null when nothing is being written. */
export function draftLabel(threadId: string | null): string | null {
  const d = threadId ? toolDrafts.value[threadId] : undefined
  if (!d) return null
  return `Writing ${d.name.replace(/_/g, ' ')}${d.chars > 0 ? ` · ${size(d.chars)}` : ''}`
}
