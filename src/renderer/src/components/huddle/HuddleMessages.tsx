import type { Block } from '../../../../shared/transcript'
import type { Actor } from '../../../../shared/actor'
import { memberIdOf } from '../../../../shared/actor'
import { huddle, memberNames } from '../../huddle-state'
import { colorOf } from '../../hat-colors'
import { personaName } from '../../state'
import { MemberAvatar } from './MemberAvatar'

/** A member's penguin, small, for a label in the editor or in a claim. Empty for the user and the assistant. */
export function ActorMark({ actor, size = 14 }: { actor: Actor; size?: number }) {
  if (!memberIdOf(actor)) return null
  const look = memberLook(actor)
  return <MemberAvatar initials={look.initials} color={look.color} size={size} avatar={look.avatar} />
}

/** The initials for a name: its first letter and the first letter of the next word, or the first two letters. */
export const initialsOf = (name: string): string => {
  const words = name.trim().split(/\s+/).filter(Boolean)
  if (words.length >= 2) return (words[0][0] + words[1][0]).toUpperCase()
  return name.slice(0, 2).toUpperCase()
}

/** The member's avatar colour, from the huddle when the member is in it. */
export const memberLook = (a: Actor): { initials: string; color: string; name: string; avatar?: { headwear: string; outfit: string } } => {
  const id = memberIdOf(a)
  const m = id ? huddle.value?.members.find((x) => x.threadId === id) : undefined
  const name = id ? memberNames.value[id] ?? m?.name ?? 'Member' : 'Member'
  return { initials: m?.initials ?? initialsOf(name), color: m ? colorOf(m.color) : colorOf(2), name, avatar: m?.avatar }
}

/** Splits text so each @Name of a known member is shown in that member's colour. */
function Mentioned({ text }: { text: string }) {
  const known = new Map<string, string>()
  for (const m of huddle.value?.members ?? []) known.set(m.name.toLowerCase(), colorOf(m.color))
  const parts = text.split(/(@[A-Za-z][\w-]*)/g)
  return (
    <>
      {parts.map((p, i) => {
        const color = p.startsWith('@') ? known.get(p.slice(1).toLowerCase()) : undefined
        return color ? <span key={i} style={{ color, fontWeight: 600 }}>{p}</span> : <span key={i}>{p}</span>
      })}
    </>
  )
}

/** A message on the huddle floor or in a member's thread: the member's avatar and name, then its words. */
export function HuddleMessage({ b }: { b: Extract<Block, { kind: 'huddle_post' }> }) {
  const look = memberLook(b.from)
  return (
    <div class="flex gap-2.5">
      <MemberAvatar initials={look.initials} color={look.color} size={28} avatar={look.avatar} />
      <div class="min-w-0">
        <div class="text-sm font-semibold" style={{ color: look.color }}>{b.name || look.name}</div>
        <div class="whitespace-pre-wrap text-sm leading-relaxed text-foreground"><Mentioned text={b.text} /></div>
      </div>
    </div>
  )
}

/** The persona's avatar and name, above its words written during a huddle. */
export function PersonaHeader() {
  const name = personaName()
  return (
    <div class="mb-1 flex items-center gap-2">
      <MemberAvatar initials={initialsOf(name)} color="#7c3aed" size={20} />
      <span class="text-xs font-semibold" style={{ color: '#7c3aed' }}>{name}</span>
    </div>
  )
}

/** The line where a huddle began or ended in the chat. */
export function HuddleMarker({ b }: { b: Extract<Block, { kind: 'huddle_marker' }> }) {
  const current = huddle.value
  const label = b.at === 'start' ? 'Huddle started' : 'Huddle ended'
  const goal = b.at === 'start' && current && current.id === b.huddleId ? ` · ${current.goal}` : ''
  return (
    <div class="flex items-center gap-2 py-1 text-xs text-muted-foreground">
      <span class="h-px flex-1 bg-border" />
      <span>{label}{goal}</span>
      <span class="h-px flex-1 bg-border" />
    </div>
  )
}
