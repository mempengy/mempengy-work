import type { Block } from '../../../../shared/transcript'
import type { Actor } from '../../../../shared/actor'
import { memberIdOf } from '../../../../shared/actor'
import { hatList, huddle, huddleDrafts, loadHats, memberNames } from '../state'
import { colorOf } from '../hat-colors'
import { personaName } from '../../state'
import { MemberAvatar } from './MemberAvatar'
import { useState } from 'preact/hooks'
import { activeId } from '../../state'
import { openTab } from '../../tabs'
import { setPane } from '../../layout'
import { useCanAnimate, useEnter } from '../../components/chat/enter'
import { Markdown, revealed } from '../../components/Markdown'
import { huddleHeading } from '../title'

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

/** The persona's look is a member's look: a penguin in its own colour and a headset, in every place a member shows. */
export const PERSONA_COLOR = '#7c3aed'
export const personaLook = (): { initials: string; color: string; name: string; avatar: { headwear: string; outfit: string } } => {
  const name = personaName()
  return { initials: initialsOf(name), color: PERSONA_COLOR, name, avatar: { headwear: 'headset', outfit: 'none' } }
}

/** The member's avatar colour, from the huddle when the member is in it. */
export const memberLook = (a: Actor): { initials: string; color: string; name: string; avatar?: { headwear: string; outfit: string } } => {
  const id = memberIdOf(a)
  const m = id ? huddle.value?.members.find((x) => x.threadId === id) : undefined
  const name = id ? memberNames.value[id] ?? m?.name ?? 'Member' : 'Member'
  // After the huddle the member is no longer in it: its look comes from its expert, found by name.
  loadHats()
  const hat = m ? undefined : hatList.value.find((h) => h.name === name)
  return { initials: m?.initials ?? hat?.initials ?? initialsOf(name), color: m ? colorOf(m.color) : colorOf(hat?.color ?? 2), name, avatar: m?.avatar ?? hat?.avatar ?? undefined }
}

/** The colour of each member's name, for the @mentions in a message. The same object until the roster changes, so a message is not redrawn for nothing. */
let colorsFor: { members: unknown; colors: Record<string, string> } | null = null
function mentionColors(): Record<string, string> {
  const members = huddle.value?.members
  if (colorsFor && colorsFor.members === members) return colorsFor.colors
  const colors: Record<string, string> = {}
  for (const m of members ?? []) colors[m.name.toLowerCase()] = colorOf(m.color)
  colorsFor = { members, colors }
  return colors
}

/** Messages in the band are flat rows, not bubbles: the avatar, a name line in the speaker's colour, then plain text. Colour stays in the avatar and the name. */
const ROW = '-mx-2 flex gap-3 rounded-xl px-2 py-1.5 transition-colors duration-150 hover:bg-muted/50'
const BODY = 'text-[15px] leading-relaxed text-foreground'
const Tag = ({ children }: { children: string }) => <span class="rounded-full border px-1.5 text-[11px] font-normal text-muted-foreground">{children}</span>
const ExpertTag = () => <Tag>Expert</Tag>

/** Opens a member's own thread beside the chat: its thinking, tool calls and edits, read as a trace. */
export function openTrace(memberThreadId: string, name: string) {
  const id = activeId.value
  if (!id) return
  openTab(id, { kind: 'expertLog', id: memberThreadId, title: `${name} · Work log` })
  setPane(id, true)
}

/** The avatar of a member, which opens its trace. */
function TraceAvatar({ actor, look, working }: { actor: Actor; look: ReturnType<typeof memberLook>; working?: boolean }) {
  const memberId = memberIdOf(actor)
  return (
    <button type="button" class="shrink-0 self-start rounded-full" title={`${look.name}: open its work log`} aria-label={`Open ${look.name}'s work log`} disabled={!memberId} onClick={() => memberId && openTrace(memberId, look.name)}>
      <MemberAvatar initials={look.initials} color={look.color} size={32} avatar={look.avatar} working={working} />
    </button>
  )
}

/** A line the huddle sent to the facilitator that the floor does not already show (a wrap-up, a full thread): a quiet note, not the user's bubble. */
export function HuddleNote({ text }: { text: string }) {
  return <div class="px-1 text-xs text-muted-foreground">Huddle · {text}</div>
}

/** A message on the huddle floor or in a member's thread: the member's avatar and name, then its words in a bubble. A run of messages from one member shares the avatar and name. */
export function HuddleMessage({ b, continued = false }: { b: Extract<Block, { kind: 'huddle_post' }>; continued?: boolean }) {
  const look = memberLook(b.from)
  const enter = useEnter(b.id)
  const live = useCanAnimate(b.id)
  const text = useEnter(b.id, 'enter-soft')
  // A message that arrives live carries on from where its typing ghost got to; one from the history is shown whole.
  const [startAt] = useState(() => {
    const at = live ? revealed.get(b.from) ?? 0 : undefined
    revealed.delete(b.from)
    return at
  })
  return (
    <div class={`${ROW} ${continued ? '-mt-1' : ''} ${enter}`}>
      {continued ? <span class="w-8 shrink-0" /> : <TraceAvatar actor={b.from} look={look} />}
      <div class="min-w-0 flex-1">
        {!continued && <div class="mb-0.5 flex items-center gap-1.5 text-sm font-medium" style={{ color: look.color }}>{b.name || look.name}<ExpertTag /></div>}
        <div class={`${BODY} ${text}`}>
          <Markdown text={b.text} startAt={startAt} mentions={mentionColors()} />
        </div>
      </div>
    </div>
  )
}

/** Opens the moderator's trace beside the chat: what it thought and which tools it used during the huddle. */
export function openModerator() {
  const id = activeId.value
  if (!id) return
  openTab(id, { kind: 'facilitatorLog' })
  setPane(id, true)
}

/** The moderator's avatar, like a member's: it opens its trace, and a ring turns while the chat is working. */
export function ModeratorAvatar({ size = 32, working = false }: { size?: number; working?: boolean }) {
  const name = personaName()
  return (
    <button type="button" class="shrink-0 self-start rounded-full" title={`${name}: open its work log`} aria-label={`Open ${name}'s work log`} onClick={openModerator}>
      <MemberAvatar {...personaLook()} size={size} working={working} />
    </button>
  )
}

/** Row look for the moderator's messages, shared with the experts'. */
export const MODERATOR_ROW = `${ROW}`
export const MESSAGE_BODY = BODY

/** The moderator's name with its tag, above its words. */
export function ModeratorName() {
  return (
    <div class="mb-0.5 flex items-center gap-1.5 text-sm font-medium" style={{ color: PERSONA_COLOR }}>
      {personaName()}
      <Tag>Moderator</Tag>
    </div>
  )
}

export interface HuddleStats { posts: number; experts: number; ms?: number }

const duration = (ms: number): string => {
  const m = Math.round(ms / 60000)
  if (m < 1) return 'under a minute'
  if (m < 60) return `${m} min`
  return `${Math.floor(m / 60)} h ${m % 60} min`
}
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`

/** Where a huddle began: a card with the goal, who is in it and the budget. Where it ended: a quiet line with what it came to and a way to the moderator's trace. */
export function HuddleMarker({ b, stats }: { b: Extract<Block, { kind: 'huddle_marker' }>; stats?: HuddleStats }) {
  const current = huddle.value
  const live = current && current.id === b.huddleId ? current : null
  const draw = useEnter(b.id, 'draw-line')
  const fade = useEnter(b.id, 'enter-soft')
  const rule = (side: string) => <span class={`h-px flex-1 ${side} bg-border ${draw}`} />
  if (b.at === 'end') {
    const parts = [plural(stats?.experts ?? 0, 'expert'), plural(stats?.posts ?? 0, 'post'), stats?.ms ? duration(stats.ms) : ''].filter(Boolean)
    return (
      <div class={`py-1 ${fade}`}>
        <div class="flex items-center gap-3 text-[13px] text-muted-foreground">
          {rule('origin-right')}
          <span>Huddle ended · {parts.join(' · ')}</span>
          {rule('origin-left')}
        </div>
        <div class="mt-1 text-center text-[13px]">
          <button type="button" class="text-primary underline decoration-border underline-offset-4 hover:decoration-current" onClick={openModerator}>View work log</button>
        </div>
      </div>
    )
  }
  const goal = b.goal || live?.goal || ''
  const { title, long } = huddleHeading(goal, b.title)
  const members = live?.members ?? []
  const running = !!live && live.status !== 'ended'
  const at = b.ts ? new Date(b.ts).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : ''
  return (
    <div class={`space-y-3 py-1 ${fade}`}>
      <div class="flex items-center gap-3 text-[13px] text-muted-foreground">
        {rule('origin-right')}
        <span class="flex items-center gap-1.5">
          <span class={`size-1.5 rounded-full ${running ? 'bg-emerald-500' : 'bg-muted-foreground/40'}`} />
          Huddle started{at && ` · ${at}`}
        </span>
        {rule('origin-left')}
      </div>
      <div class="overflow-hidden rounded-2xl border bg-card">
      <div class="px-5 py-4">
        {title && <div role="heading" aria-level={3} class="font-serif text-[19px] font-normal leading-snug tracking-normal">{title}</div>}
        {long && <p class="mt-1.5 line-clamp-2 text-[13px] leading-relaxed text-muted-foreground" title={goal}>{goal}</p>}
      </div>
      {live && (
        <div class="flex items-center gap-3 border-t px-5 py-3 text-[13px] text-muted-foreground">
          <span class="flex shrink-0">
            <span class="rounded-full ring-2 ring-card"><MemberAvatar {...personaLook()} size={24} /></span>
            {members.map((m) => (
              <span key={m.threadId} class="-ml-1.5 rounded-full ring-2 ring-card"><MemberAvatar initials={m.initials} color={colorOf(m.color)} size={24} avatar={m.avatar} /></span>
            ))}
          </span>
          <span class="min-w-0 flex-1 truncate">{members.map((m) => m.name).join(', ')}</span>
          {live.budgetTokens > 0 && <span class="shrink-0">{live.budgetTokens >= 1_000_000 ? `${+(live.budgetTokens / 1_000_000).toFixed(1)}M` : `${Math.round(live.budgetTokens / 1000)}k`} token budget</span>}
        </div>
      )}
      </div>
    </div>
  )
}

/** Members' messages that are still being written: the penguin and name with three dots, then the words as they come. */
export function HuddleDrafts({ threadId }: { threadId: string | null }) {
  const drafts = Object.values(huddleDrafts.value).filter((d) => d.threadId === threadId)
  if (!drafts.length) return null
  return (
    <>
      {drafts.map((d) => {
        const look = memberLook(d.from as Actor)
        return (
          <div key={d.from} class={`${ROW} enter-soft`} aria-live="polite">
            <MemberAvatar initials={look.initials} color={look.color} size={32} avatar={look.avatar} working />
            <div class="min-w-0 flex-1">
              <div class="mb-0.5 flex items-center gap-1.5 text-sm font-medium" style={{ color: look.color }}>
                {d.name || look.name}<ExpertTag />
                {d.to && <span class="ml-1 text-xs font-normal text-muted-foreground">to {d.to}</span>}
              </div>
              <div class={BODY}>
                {d.text ? (
                  <>
                    <Markdown text={d.text} streaming revealKey={d.from} mentions={mentionColors()} />
                    <span class="caret" aria-hidden="true" />
                  </>
                ) : (
                  <div class="dots py-1 text-muted-foreground" role="status" aria-label={`${d.name} is typing`}>
                    <span /><span /><span />
                  </div>
                )}
              </div>
            </div>
          </div>
        )
      })}
    </>
  )
}
