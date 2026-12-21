import { useState } from 'preact/hooks'
import type { HuddleInfo, HuddleMemberInfo } from '../../../../shared/ipc'
import { api } from '../../api'
import { colorOf } from '../../hat-colors'
import { notice, personaName } from '../../state'
import { ipcErrorMessage } from '@/lib/errors'
import { Button } from '../ui/button'
import { MemberAvatar } from './MemberAvatar'
import { initialsOf } from './HuddleMessages'

const kTokens = (n: number) => `${Math.round(n / 1000)}k`

/** The members in the chat header, with the token budget and End. A banner under it says what state the huddle is in. */
export function HuddleRoster({ threadId, info, onOpenMember }: { threadId: string; info: HuddleInfo; onOpenMember?: (m: HuddleMemberInfo) => void }) {
  const [menu, setMenu] = useState<string | null>(null)
  const run = async (f: () => Promise<unknown>) => {
    try {
      await f()
    } catch (e) {
      notice.value = ipcErrorMessage(e)
    }
  }
  const members = info.members.filter((m) => m.status !== 'removed')
  return (
    <div class="border-b bg-card/60 px-3 py-2">
      <div class="flex items-center gap-3">
        <div class="flex items-start gap-3 overflow-x-auto">
          <div class="flex flex-col items-center gap-0.5">
            <MemberAvatar initials={initialsOf(personaName())} color="#7c3aed" size={28} />
            <span class="text-[10px] text-muted-foreground">moderating</span>
          </div>
          {members.map((m) => (
            <div key={m.threadId} class="relative flex flex-col items-center gap-0.5">
              <button type="button" class="rounded-full" aria-label={`${m.name} options`} onClick={() => setMenu(menu === m.threadId ? null : m.threadId)}>
                <MemberAvatar initials={m.initials} color={colorOf(m.color)} size={28} working={m.status === 'running'} avatar={m.avatar} />
              </button>
              <span class="max-w-20 truncate text-[10px] font-medium" style={{ color: colorOf(m.color) }}>{m.name}</span>
              <span class="max-w-24 truncate text-[10px] text-muted-foreground">{m.doing || m.status}</span>
              {menu === m.threadId && (
                <div class="absolute top-full left-0 z-20 mt-1 min-w-40 rounded-md border bg-popover p-1 text-sm shadow-md" role="menu">
                  {onOpenMember && (
                    <button type="button" role="menuitem" class="block w-full rounded px-2 py-1 text-left hover:bg-accent" onClick={() => (setMenu(null), onOpenMember(m))}>
                      Open transcript
                    </button>
                  )}
                  <button
                    type="button"
                    role="menuitem"
                    class="block w-full rounded px-2 py-1 text-left hover:bg-accent"
                    onClick={() => (setMenu(null), void run(() => api.huddle.remove(threadId, m.name)))}
                  >
                    Remove from huddle
                  </button>
                </div>
              )}
            </div>
          ))}
        </div>
        <div class="ml-auto flex shrink-0 items-center gap-2 text-xs text-muted-foreground">
          <span title="Tokens used by the huddle, against its budget">{kTokens(info.usedTokens)} / {kTokens(info.budgetTokens)}</span>
          {info.status !== 'ending' && (
            <Button size="sm" variant="outline" onClick={() => void run(() => api.huddle.end(threadId))}>End huddle</Button>
          )}
        </div>
      </div>
      <HuddleBanner threadId={threadId} info={info} />
    </div>
  )
}

/** One banner at a time: wrapping up, a budget that ran out, or a pause. */
export function HuddleBanner({ threadId, info }: { threadId: string; info: HuddleInfo }) {
  const run = async (f: () => Promise<unknown>) => {
    try {
      await f()
    } catch (e) {
      notice.value = ipcErrorMessage(e)
    }
  }
  if (info.status === 'ending') {
    const live = info.members.filter((m) => m.status !== 'removed')
    const done = live.filter((m) => m.status === 'done' || m.status === 'blocked').length
    return <Banner>Wrapping up: members are finishing their current edits. <span class="ml-auto">{done} of {live.length} done</span></Banner>
  }
  if (info.status === 'paused' && info.budgetReached) {
    return (
      <Banner>
        This huddle used its {kTokens(info.budgetTokens)}-token budget.
        <span class="ml-auto flex gap-2">
          <Button size="sm" variant="outline" onClick={() => void run(() => api.huddle.keepGoing(threadId))}>Keep going (+200k)</Button>
          <Button size="sm" variant="outline" onClick={() => void run(() => api.huddle.end(threadId))}>Stop and summarise</Button>
        </span>
      </Banner>
    )
  }
  if (info.status === 'paused') {
    return (
      <Banner>
        Huddle paused. Members stopped mid-task; no edits were left half-done.
        <span class="ml-auto flex gap-2">
          <Button size="sm" variant="outline" onClick={() => void run(() => api.huddle.resume(threadId))}>Resume</Button>
          <Button size="sm" variant="outline" onClick={() => void run(() => api.huddle.end(threadId))}>End with summary</Button>
        </span>
      </Banner>
    )
  }
  return null
}

function Banner({ children }: { children: preact.ComponentChildren }) {
  return <div class="mt-2 flex items-center gap-2 rounded-md bg-muted px-3 py-1.5 text-xs text-foreground">{children}</div>
}
