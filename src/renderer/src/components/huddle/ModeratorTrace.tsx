import { Loader2, Check } from 'lucide-preact'
import { useEffect, useRef } from 'preact/hooks'
import { stateOf } from '@/agent'
import { activeId, personaName } from '@/state'
import { moderatorBlocks } from '../../../../shared/huddle-lines'
import { Blocks } from '../chat/Blocks'
import { Calm } from '../chat/enter'
import { useStickToBottom } from '../ui/motion'
import { MemberAvatar } from './MemberAvatar'
import { initialsOf } from './HuddleMessages'

/** What the moderator thought and did during the huddle, drawn like a subagent's trace and read-only. The chat itself shows only what it said. */
export function ModeratorTrace() {
  const id = activeId.value
  const st = stateOf(id)
  const blocks = moderatorBlocks(st.blocks)
  const working = st.status === 'running'
  const name = personaName()
  const { ref, follow } = useStickToBottom<HTMLDivElement>()
  const calm = useRef(-1)
  if (calm.current < 0) calm.current = blocks.length ? blocks[blocks.length - 1].id : 0
  useEffect(() => follow?.(), [blocks.length])
  return (
    <div class="flex h-full flex-col">
      <div class="flex shrink-0 items-center gap-3 border-b px-6 py-4">
        <MemberAvatar initials={initialsOf(name)} color="#7c3aed" size={32} working={working} />
        <div class="min-w-0">
          <div class="text-sm font-semibold">{name} <span class="ml-1 rounded-full border px-1.5 py-px text-[10px] font-medium uppercase tracking-wide text-muted-foreground">Moderator</span></div>
          <div class="text-xs text-muted-foreground">Thinking and tool calls during the huddle</div>
        </div>
        <span class="ml-auto flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground">
          {working ? <Loader2 size={12} class="animate-spin text-primary" /> : <Check size={12} class="text-success" />}
          {working ? 'Working' : 'Idle'}
        </span>
      </div>
      <div ref={ref} class="scroll-y min-h-0 flex-1">
        <Calm.Provider value={working ? calm.current : Infinity}>
          <div class="flex flex-col gap-4 px-6 py-5">
            {blocks.length === 0 && <div class="text-xs text-muted-foreground">Nothing yet. When {name} thinks or uses a tool during a huddle, it shows here.</div>}
            <Blocks st={{ ...st, blocks }} status={working ? 'running' : 'idle'} scrollRef={ref} workLog />
          </div>
        </Calm.Provider>
      </div>
    </div>
  )
}
