import { useEffect, useState } from 'preact/hooks'
import { DEFAULT_BUDGET_TOKENS, MAX_MEMBERS, PRESET_HATS, type Hat } from '../../../../shared/hats'
import { api } from '../../api'
import { huddle } from '../../huddle-state'
import { colorOf } from '../../hat-colors'
import { notice, personaName } from '../../state'
import { ipcErrorMessage } from '@/lib/errors'
import { Button } from '../ui/button'
import { Modal } from '../ui/dialog'
import { Input } from '../ui/input'
import { Checkbox } from '../ui/checkbox'
import { MemberAvatar } from './MemberAvatar'

export interface HuddleDialogStart {
  goal?: string
  hatIds?: string[]
}

/**
 * Starts a huddle in a chat, or adds experts to the running one. Each card is one expert; the footer says what it will cost.
 * `start` is set when the approval card asks to change the hats: the dialog opens with those ticked and the goal filled in.
 */
export function HuddleDialog({ open, threadId, start, onClose }: { open: boolean; threadId: string | null; start?: HuddleDialogStart; onClose: () => void }) {
  const [hats, setHats] = useState<Hat[]>(PRESET_HATS)
  const [goal, setGoal] = useState('')
  const [picked, setPicked] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  const current = huddle.value && huddle.value.status !== 'ended' ? huddle.value : null
  const present = new Set((current?.members ?? []).filter((m) => m.status !== 'removed').map((m) => m.hatId))

  useEffect(() => {
    if (!open) return
    setGoal(start?.goal ?? '')
    setPicked(start?.hatIds ?? [])
    void api.hats.list().then(setHats, () => setHats(PRESET_HATS))
    // Only when the dialog opens: the parent's changing props must not reset what the user is ticking.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  const toggle = (id: string) => setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]))
  const adding = picked.filter((id) => !present.has(id))
  const total = current ? present.size + adding.length : picked.length
  const cost = total + 1
  const canStart = current ? adding.length > 0 : picked.length > 0 && goal.trim().length > 0 && !!threadId
  const submit = async () => {
    if (!threadId || !canStart || busy) return
    setBusy(true)
    try {
      if (current) for (const id of adding) await api.huddle.add(threadId, id)
      else await api.huddle.start(threadId, goal.trim(), picked)
      onClose()
    } catch (e) {
      notice.value = ipcErrorMessage(e)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal open={open} onOpenChange={(o) => !o && onClose()} title={current ? 'Add to huddle' : 'Start a huddle'} description={`Experts join this chat and work on its documents with ${personaName()}.`}>
      {!current && (
        <label class="mt-3 block text-sm">
          <span class="mb-1 block text-muted-foreground">Goal</span>
          <Input value={goal} placeholder="What should the huddle settle or produce?" onInput={(e) => setGoal((e.currentTarget as HTMLInputElement).value)} />
        </label>
      )}
      <div class="mt-3 grid grid-cols-2 gap-2">
        {hats.map((h) => {
          const already = present.has(h.id)
          const on = already || picked.includes(h.id)
          return (
            <button
              key={h.id}
              type="button"
              disabled={already || (!on && total >= MAX_MEMBERS)}
              onClick={() => toggle(h.id)}
              aria-pressed={on}
              class="flex items-start gap-2.5 rounded-lg border p-2.5 text-left transition-colors hover:bg-accent/60 disabled:opacity-60"
              style={on ? { borderColor: colorOf(h.color) } : undefined}
            >
              <MemberAvatar initials={h.initials} color={colorOf(h.color)} size={28} avatar={h.avatar} />
              <span class="min-w-0 flex-1">
                <span class="block text-sm font-medium">{h.name}{already && <span class="ml-1 text-xs text-muted-foreground">(in the huddle)</span>}</span>
                <span class="block truncate text-xs text-muted-foreground">{h.short}</span>
              </span>
              <Checkbox checked={on} disabled tabIndex={-1} aria-hidden />
            </button>
          )
        })}
      </div>
      <div class="mt-4 flex items-center gap-2">
        <span class="mr-auto text-xs text-muted-foreground">
          {total} member{total === 1 ? '' : 's'} · about {cost}× a normal reply · stops at {Math.round(DEFAULT_BUDGET_TOKENS / 1000)}k tokens
        </span>
        <Button variant="ghost" onClick={onClose}>Cancel</Button>
        <Button disabled={!canStart || busy} onClick={() => void submit()}>{current ? 'Add to huddle' : 'Start huddle'}</Button>
      </div>
    </Modal>
  )
}
