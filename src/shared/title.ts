import { splitQuotes } from './quotes'

const MAX = 48

/** The title a thread gets from its first message, until a better one is written. */
export function provisionalTitle(text: string, attachmentName?: string): string {
  return (splitQuotes(text).question.replace(/\s+/g, ' ').trim() || attachmentName || 'New task').slice(0, MAX)
}

/** Tidy a model's answer into a sidebar title: one line, no quotes, markdown or closing punctuation. Null if nothing usable is left. */
export function cleanTitle(raw: string): string | null {
  let t = raw
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .split('\n')
    .map((l) => l.trim())
    .find((l) => l.length > 0)
  if (!t) return null
  t = t
    .replace(/^(title|conversation title)\s*[:\-–]\s*/i, '')
    .replace(/^[#>*_\s"'“”‘’`]+/, '')
    .replace(/[.!?:;,*_\s"'“”‘’`]+$/, '')
    .replace(/\s+/g, ' ')
    .trim()
  if (t.length < 2) return null
  return t.length > 60 ? t.slice(0, 57).trimEnd() + '…' : t
}
