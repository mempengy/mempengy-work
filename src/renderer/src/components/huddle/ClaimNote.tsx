import { huddle } from '../../huddle-state'
import { ActorMark, memberLook } from './HuddleMessages'

/** What a claim's part reads as to the user: a heading's text, "slide 3", a range, a node, or the whole page. */
export const partLabel = (part: string): string => {
  if (part === 'page') return 'the page'
  if (part.startsWith('heading:')) return part.slice('heading:'.length)
  if (part.startsWith('slide:')) return `slide ${part.slice('slide:'.length)}`
  if (part.startsWith('range:')) return part.slice('range:'.length)
  if (part.startsWith('node:')) return `node ${part.slice('node:'.length)}`
  return part
}

/** Who is working on which part of this artifact right now, in each member's colour. Empty when no huddle has a claim here. */
export function ClaimNote({ artifactId, class: cls }: { artifactId: number; class?: string }) {
  const claims = (huddle.value?.claims ?? []).filter((c) => c.artifactId === artifactId)
  if (!claims.length) return null
  return (
    <div class={cls ?? 'flex flex-wrap items-center gap-1.5 px-3 py-1'} aria-live="polite">
      {claims.map((c) => {
        const who = memberLook(c.actor)
        return (
          <span key={`${c.part}:${c.actor}`} class="pop inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium text-white" style={{ background: who.color }}>
            <ActorMark actor={c.actor} size={16} />
            <span key={partLabel(c.part)} class="ticker-in">{who.name} is editing {partLabel(c.part)}</span>
          </span>
        )
      })}
    </div>
  )
}
