import { useEffect, useState } from 'preact/hooks'
import { PRESET_HATS, type Hat } from '../../../../shared/hats'
import type { HatInput } from '../../../../shared/ipc'
import { settings, notice } from '@/state'
import { ipcErrorMessage } from '@/lib/errors'
import { cn } from '@/lib/utils'
import { api } from '@/api'
import { Button } from '../ui/button'
import { Input } from '../ui/input'
import { Textarea } from '../ui/textarea'
import { Select } from '../ui/select'
import { HAT_COLORS, colorOf } from '../../hat-colors'
import { HEADWEAR, OUTFITS } from '../huddle/penguin-parts'
import { PenguinAvatar } from '../huddle/PenguinAvatar'
import { MemberAvatar } from '../huddle/MemberAvatar'

const blank = (): HatInput => ({ name: '', color: 2, short: '', prompt: '', avatar: { headwear: 'none', outfit: 'none' }, model: null })

/** The experts: the presets (read only) and the ones the user made, each with a penguin, a colour, a prompt and an optional model. */
export function Hats() {
  const [list, setList] = useState<Hat[]>([])
  const [editing, setEditing] = useState<HatInput | null>(null)
  const [busy, setBusy] = useState(false)
  // A reply that is not a list shows the presets alone, so the page always renders.
  const load = () => void api.hats.list().then((l) => setList(Array.isArray(l) ? l : PRESET_HATS), (e) => (notice.value = ipcErrorMessage(e)))
  useEffect(load, [])
  const presetIds = new Set(PRESET_HATS.map((h) => h.id))
  const presets = list.filter((h) => presetIds.has(h.id))
  const custom = list.filter((h) => !presetIds.has(h.id))
  const pick = (h: Hat) =>
    setEditing({ id: h.id, name: h.name, initials: h.initials, color: h.color, short: h.short, prompt: h.prompt, avatar: h.avatar ?? { headwear: 'none', outfit: 'none' }, model: h.model ?? null })
  const save = async () => {
    if (!editing) return
    setBusy(true)
    try {
      const saved = await api.hats.save(editing)
      setEditing(null)
      load()
      notice.value = `Saved ${saved.name}.`
    } catch (e) {
      notice.value = ipcErrorMessage(e)
    } finally {
      setBusy(false)
    }
  }
  const remove = async (id: string) => {
    try {
      await api.hats.remove(id)
      setEditing(null)
      load()
    } catch (e) {
      notice.value = ipcErrorMessage(e)
    }
  }
  const models = settings.value?.models ?? []
  const avatar = editing?.avatar ?? { headwear: 'none', outfit: 'none' }
  return (
    <div class="grid gap-6 md:grid-cols-[220px_1fr]">
      <div class="space-y-4">
        <div>
          <div class="mb-1 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">Presets</div>
          {presets.map((h) => (
            <div key={h.id} class="flex items-center gap-2 px-1 py-1 text-sm">
              <MemberAvatar initials={h.initials} color={colorOf(h.color)} size={24} avatar={h.avatar} />
              <span class="truncate">{h.name}</span>
            </div>
          ))}
        </div>
        <div>
          <div class="mb-1 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">Your experts</div>
          {custom.length === 0 && <div class="px-1 text-xs text-muted-foreground">None yet.</div>}
          {custom.map((h) => (
            <button key={h.id} type="button" class={cn('flex w-full items-center gap-2 rounded-md px-1 py-1 text-left text-sm hover:bg-accent/60', editing?.id === h.id && 'bg-accent')} onClick={() => pick(h)}>
              <MemberAvatar initials={h.initials} color={colorOf(h.color)} size={24} avatar={h.avatar} />
              <span class="truncate">{h.name}</span>
            </button>
          ))}
          <Button variant="outline" size="sm" class="mt-2" onClick={() => setEditing(blank())}>New expert</Button>
        </div>
      </div>
      {editing ? (
        <form class="space-y-4" onSubmit={(e) => (e.preventDefault(), void save())}>
          <div class="flex items-center gap-4">
            <PenguinAvatar color={colorOf(editing.color)} headwear={avatar.headwear} outfit={avatar.outfit} size={72} />
            <MemberAvatar initials={editing.name.slice(0, 2).toUpperCase() || '?'} color={colorOf(editing.color)} size={24} avatar={avatar} />
          </div>
          <label class="block text-sm">
            <span class="mb-1 block text-muted-foreground">Name</span>
            <Input value={editing.name} onInput={(e) => setEditing({ ...editing, name: (e.currentTarget as HTMLInputElement).value })} />
          </label>
          <label class="block text-sm">
            <span class="mb-1 block text-muted-foreground">Short description</span>
            <Input value={editing.short} onInput={(e) => setEditing({ ...editing, short: (e.currentTarget as HTMLInputElement).value })} />
          </label>
          <label class="block text-sm">
            <span class="mb-1 block text-muted-foreground">Prompt: what it looks for and how it works</span>
            <Textarea rows={5} value={editing.prompt} onInput={(e) => setEditing({ ...editing, prompt: (e.currentTarget as HTMLTextAreaElement).value })} />
          </label>
          <div class="text-sm">
            <span class="mb-1 block text-muted-foreground">Colour</span>
            <div class="flex gap-1.5">
              {HAT_COLORS.slice(1).map((c, i) => (
                <button key={c} type="button" aria-label={`Colour ${i + 2}`} aria-pressed={editing.color === i + 2} class={cn('size-6 rounded-full border-2', editing.color === i + 2 ? 'border-foreground' : 'border-transparent')} style={{ background: c }} onClick={() => setEditing({ ...editing, color: i + 2 })} />
              ))}
            </div>
          </div>
          <div class="grid grid-cols-2 gap-3 text-sm">
            <label class="block">
              <span class="mb-1 block text-muted-foreground">Headwear</span>
              <Select value={avatar.headwear} onChange={(e) => setEditing({ ...editing, avatar: { ...avatar, headwear: (e.currentTarget as HTMLSelectElement).value } })}>
                {Object.keys(HEADWEAR).map((k) => <option key={k} value={k}>{k}</option>)}
              </Select>
            </label>
            <label class="block">
              <span class="mb-1 block text-muted-foreground">Outfit</span>
              <Select value={avatar.outfit} onChange={(e) => setEditing({ ...editing, avatar: { ...avatar, outfit: (e.currentTarget as HTMLSelectElement).value } })}>
                {Object.keys(OUTFITS).map((k) => <option key={k} value={k}>{k}</option>)}
              </Select>
            </label>
          </div>
          <label class="block text-sm">
            <span class="mb-1 block text-muted-foreground">Model</span>
            <Select value={editing.model ?? ''} onChange={(e) => setEditing({ ...editing, model: (e.currentTarget as HTMLSelectElement).value || null })}>
              <option value="">The chat's model</option>
              {models.map((m) => <option key={`${m.provider}:${m.id}`} value={`${m.provider}:${m.id}`}>{m.id}</option>)}
            </Select>
          </label>
          <div class="flex items-center gap-2">
            {editing.id && <Button variant="ghost" type="button" onClick={() => void remove(editing.id!)}>Delete</Button>}
            <Button variant="ghost" type="button" class="ml-auto" onClick={() => setEditing(null)}>Cancel</Button>
            <Button type="submit" disabled={busy}>Save expert</Button>
          </div>
        </form>
      ) : (
        <p class="text-sm text-muted-foreground">Pick an expert to change it, or make a new one. Presets stay as they are.</p>
      )}
    </div>
  )
}
