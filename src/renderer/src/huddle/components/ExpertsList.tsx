import { theme } from '../../../../themes/active'
import { ChevronRight, Users } from 'lucide-preact'
import { useEffect, useState } from 'preact/hooks'
import type { Hat } from '../../../../shared/huddle/hats'
import { PRESET_HATS } from '../../../../shared/huddle/hats'
import { memberActor } from '../../../../shared/actor'
import { api } from '../../api'
import { colorOf } from '../hat-colors'
import { docList } from '../../docs'
import { huddle, memberNames } from '../state'
import { activeId, notice, personaName } from '../../state'
import { ipcErrorMessage } from '@/lib/errors'
import { loadHuddle } from '../api'
import { stateOf } from '../../agent'
import { MemberAvatar } from './MemberAvatar'
import { PERSONA_COLOR, initialsOf, openModerator, openTrace, personaLook } from './HuddleMessages'

const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`
const { done: GREEN, waiting: AMBER, blocked: RED } = theme.colors.status

/** A status such as `reading "Pricing brief"` with the document title picked out. */
function Status({ text }: { text: string }) {
  const m = /^(\w+(?: \w+)?) "(.+)"$/.exec(text)
  const cap = (t: string) => t.charAt(0).toUpperCase() + t.slice(1)
  if (!m) return <>{cap(text)}</>
  return <>{cap(m[1])} <i class="not-italic text-primary">{m[2]}</i></>
}

/** Everyone who has been in this conversation's huddles, grouped: the moderator, the experts in the running huddle, and earlier ones. Opening one shows its work log. */
export function ExpertsList() {
  const id = activeId.value
  const [hats, setHats] = useState<Hat[]>(PRESET_HATS)
  useEffect(() => {
    void api.hats.list(id ?? undefined).then((l) => setHats(Array.isArray(l) && l.length ? l : PRESET_HATS), () => setHats(PRESET_HATS))
  }, [id, huddle.value?.members.length, Object.keys(memberNames.value).length])
  const makePermanent = (hatId: string, hatName: string) => {
    if (!id) return
    api.hats.promote(id, hatId).then(
      () => { notice.value = `${hatName} is now one of your experts.`; void api.hats.list(id).then(setHats); void loadHuddle(id) },
      (e) => (notice.value = ipcErrorMessage(e))
    )
  }
  const info = huddle.value
  const live = info && info.status !== 'ended' ? info.members.filter((m) => m.status !== 'removed') : []
  const liveIds = new Set(live.map((m) => m.threadId))
  const earlierIds = Object.keys(memberNames.value).filter((tid) => !liveIds.has(tid))
  const working = id ? stateOf(id).status === 'running' : false
  const name = personaName()
  const busy = live.filter((m) => m.status === 'running' || m.status === 'queued')
  const editedBy = (tid: string) => docList.value.filter((d) => d.actor === memberActor(tid)).length
  const empty = live.length === 0 && earlierIds.length === 0
  const sub = [live.length ? `${live.length} in this Huddle` : '', earlierIds.length ? `${earlierIds.length} from earlier` : ''].filter(Boolean).join(' · ')
  return (
    <div class="flex h-full flex-col">
      <div class="px-4 pb-2 pt-3.5">
        <div class="text-[15px] font-medium">Experts</div>
        <div class="mt-0.5 text-xs text-muted-foreground">{sub || 'Everyone who joins this conversation shows up here.'}</div>
      </div>
      <div class="scroll-y flex-1 pb-3">
        {empty ? (
          <div class="grid h-full place-items-center px-6 text-center">
            <div>
              <Users size={20} class="mx-auto mb-2 text-muted-foreground" />
              <div class="text-sm font-medium">No experts yet</div>
              <div class="mt-1 max-w-56 text-xs text-muted-foreground">Start Huddle, or @-mention an expert in a message, and they show up here.</div>
            </div>
          </div>
        ) : (
          <>
            <Section label="Moderator" />
            <Row
              onOpen={openModerator}
              color={PERSONA_COLOR}
              name={name}
              role="Runs Huddle"
              dot="var(--muted-foreground)"
              line={working ? (busy.length ? 'Waiting for the experts' : 'Thinking') : 'Idle'}
              avatar={<MemberAvatar {...personaLook()} size={36} working={working} />}
            />
            {live.length > 0 && <Section label="In Huddle" />}
            {live.map((m, i) => {
              const color = colorOf(m.color)
              const dot = m.status === 'done' ? GREEN : m.status === 'blocked' ? RED : m.status === 'queued' || /^waiting/.test(m.doing) ? AMBER : m.status === 'running' ? color : 'var(--muted-foreground)'
              const text = m.status === 'done' ? 'Done' : m.status === 'blocked' ? 'Blocked' : m.doing || (m.status === 'idle' ? 'Idle' : m.status === 'queued' ? 'Waiting for a turn' : 'Thinking')
              const hatched = hats.some((h) => h.id === m.hatId && h.hatched)
              return <Row key={m.threadId} first={i === 0} onOpen={() => openTrace(m.threadId, m.name)} color={color} name={m.name} role={hatched ? 'Hatched expert' : 'Expert'} dot={dot} line={<Status text={text} />} avatar={<MemberAvatar initials={m.initials} color={color} size={36} avatar={m.avatar} />} action={hatched ? { label: 'Make permanent', run: () => makePermanent(m.hatId, m.name) } : undefined} />
            })}
            {earlierIds.length > 0 && <Section label="Earlier" />}
            {earlierIds.map((tid, i) => {
              const nm = memberNames.value[tid] ?? 'Expert'
              const hat = hats.find((h) => h.name === nm)
              const color = colorOf(hat?.color ?? 2)
              const n = editedBy(tid)
              return (
                <Row
                  key={tid}
                  first={i === 0}
                  dim
                  onOpen={() => openTrace(tid, nm)}
                  color={color}
                  name={nm}
                  role={hat?.hatched ? 'Hatched expert' : 'Expert'}
                  action={hat?.hatched ? { label: 'Make permanent', run: () => makePermanent(hat.id, nm) } : undefined}
                  dot={GREEN}
                  line={n ? `Done · last edited ${plural(n, 'document')}` : 'Done'}
                  avatar={<MemberAvatar initials={hat?.initials ?? initialsOf(nm)} color={color} size={36} avatar={hat?.avatar} />}
                />
              )
            })}
          </>
        )}
      </div>
    </div>
  )
}

function Section({ label }: { label: string }) {
  return <div class="px-4 pb-1 pt-3 text-[11px] font-medium uppercase tracking-wide text-muted-foreground/70">{label}</div>
}

function Row({ onOpen, name, role, line, color, dot, avatar, action, first = true, dim = false }: { action?: { label: string; run: () => void }; onOpen: () => void; name: string; role: string; line: preact.ComponentChildren; color: string; dot: string; avatar: preact.ComponentChildren; first?: boolean; dim?: boolean }) {
  return (
    <div class="group/wrap relative">
    <button type="button" onClick={onOpen} title={`Open ${name}'s work log`} class={`group/row relative flex w-full items-start gap-3 px-4 py-2.5 text-left transition-colors hover:bg-muted/60 ${first ? '' : 'before:absolute before:inset-x-4 before:top-0 before:h-px before:bg-border/70'} ${dim ? 'opacity-70 hover:opacity-100' : ''}`}>
      <span class="relative flex shrink-0">
        {avatar}
        <span class="absolute -bottom-px -right-px size-2.5 rounded-full border-2 border-background transition-colors duration-300" style={{ background: dot }} />
      </span>
      <span class="min-w-0 flex-1">
        <span class="flex items-baseline gap-1.5 text-sm font-medium" style={{ color }}>
          {name}
          <span class="text-xs font-normal text-muted-foreground">{role}</span>
        </span>
        <span class="mt-0.5 block truncate text-[12.5px] leading-snug text-muted-foreground">{line}</span>
      </span>
      <ChevronRight size={16} class="mt-2 shrink-0 text-muted-foreground/50 transition-transform group-hover/row:translate-x-0.5 group-hover/row:text-muted-foreground" />
    </button>
    {action && (
      <button type="button" onClick={action.run} class="absolute right-9 top-2.5 rounded-md border bg-card px-2 py-0.5 text-[11px] text-muted-foreground opacity-0 transition-opacity hover:text-foreground focus-visible:opacity-100 group-hover/wrap:opacity-100">
        {action.label}
      </button>
    )}
    </div>
  )
}
