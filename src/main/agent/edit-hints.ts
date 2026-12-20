/**
 * When an edit's old text is not in the file, the usual cause is a small difference: indentation, trailing spaces, a line that moved,
 * text the model remembers from before another edit. Saying only "not found" sends it round the same loop again. This finds the part
 * of the file that is closest to what it asked for, and says what differs, so the next try can copy the real text.
 */

const MAX_FILE_CHARS = 1_000_000
const MAX_SHOWN_LINES = 12
const MIN_SIMILARITY = 0.55

const normalize = (s: string) => s.replace(/\s+/g, ' ').trim()

/** Character pairs of a string, counted: the basis of the Dice similarity. */
function bigrams(s: string): Map<string, number> {
  const m = new Map<string, number>()
  for (let i = 0; i < s.length - 1; i++) {
    const g = s.slice(i, i + 2)
    m.set(g, (m.get(g) ?? 0) + 1)
  }
  return m
}

function dice(a: Map<string, number>, an: number, b: string): number {
  if (an === 0 || b.length < 2) return a.size === 0 && b.length < 2 && an === 0 ? 1 : 0
  let shared = 0
  const seen = new Map<string, number>()
  for (let i = 0; i < b.length - 1; i++) {
    const g = b.slice(i, i + 2)
    const used = seen.get(g) ?? 0
    if (used < (a.get(g) ?? 0)) {
      shared++
      seen.set(g, used + 1)
    }
  }
  return (2 * shared) / (an + (b.length - 1))
}

export interface Closest {
  /** 1-based, inclusive. */
  from: number
  to: number
  similarity: number
  /** The same words with different spacing, indentation or line breaks. */
  whitespaceOnly: boolean
  text: string
}

/** The lines of `text` that look most like `needle`, or null when nothing is close. Pure. */
export function closestMatch(text: string, needle: string): Closest | null {
  if (!needle.trim() || text.length > MAX_FILE_CHARS) return null
  const lines = text.split('\n')
  const want = needle.replace(/\n$/, '').split('\n').length
  const target = normalize(needle)
  if (!target) return null
  const grams = bigrams(target)
  const total = Math.max(0, target.length - 1)
  let best = null as Closest | null
  // A window the size of the request, and one line either side: a request that dropped or added a line still lines up with one of them.
  for (const size of new Set([want, Math.max(1, want - 1), want + 1])) {
    for (let i = 0; i + size <= lines.length; i++) {
      const window = lines.slice(i, i + size).join('\n')
      const flat = normalize(window)
      if (!flat) continue
      const sim = flat === target ? 1 : dice(grams, total, flat)
      if (sim > (best?.similarity ?? 0)) {
        best = { from: i + 1, to: i + size, similarity: sim, whitespaceOnly: flat === target, text: window }
      }
    }
  }
  return best && best.similarity >= MIN_SIMILARITY ? best : null
}

/** The sentence added to a "not found" error, or an empty string when nothing in the file is close. */
export function notFoundHint(text: string, needle: string): string {
  const c = closestMatch(text, needle)
  if (!c) return ''
  const shown = c.text.split('\n')
  const body = shown
    .slice(0, MAX_SHOWN_LINES)
    .map((l, i) => `${c.from + i}\t${l}`)
    .join('\n')
  const more = shown.length > MAX_SHOWN_LINES ? `\n… (${shown.length - MAX_SHOWN_LINES} more lines)` : ''
  const where = c.from === c.to ? `line ${c.from}` : `lines ${c.from}-${c.to}`
  const why = c.whitespaceOnly ? 'The words are the same; only the spacing, indentation or line breaks differ. Copy the text exactly as it is here.' : `It is ${Math.round(c.similarity * 100)}% similar. Compare it with what you wrote, and copy the real text.`
  return `\nClosest text in the file (${where}). ${why}\n${body}${more}`
}
