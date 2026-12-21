import { Check } from 'lucide-preact'
import { useState } from 'preact/hooks'
import { DEFAULT_PERSONA, PROFILE_LIMITS } from '../../../../shared/ipc'
import { restartOnboarding, settings } from '@/state'
import { api } from '@/api'
import { Button } from '../ui/button'
import { Alert } from '../ui/alert'
import { Input } from '../ui/input'
import { Textarea } from '../ui/textarea'
import { errText } from './shared'

const TONES = ['Warm and concise', 'Direct, no filler', 'Playful, light humour', 'Formal and precise']

export function ProfileTab() {
  const s = settings.value!
  const [saved, setSaved] = useState(s.profile)
  const [draft, setDraft] = useState(s.profile)
  const [busy, setBusy] = useState(false)
  const [flash, setFlash] = useState(false)
  const [err, setErr] = useState('')
  const dirty = draft.personaName !== saved.personaName || draft.tone !== saved.tone || draft.userName !== saved.userName
  const set = (k: keyof typeof draft) => (e: Event) => setDraft({ ...draft, [k]: (e.target as HTMLInputElement).value })
  const save = async () => {
    setBusy(true)
    setErr('')
    try {
      settings.value = await api.profile.set(draft)
      setSaved(settings.value.profile)
      setDraft(settings.value.profile)
      setFlash(true)
      setTimeout(() => setFlash(false), 1600)
    } catch (e) {
      setErr(errText(e))
    } finally {
      setBusy(false)
    }
  }
  const submitKey = (e: KeyboardEvent) => (e.metaKey || e.ctrlKey) && e.key === 'Enter' && (e.preventDefault(), void save())
  return (
    <div class="grid gap-7">
      {err && <Alert>{err}</Alert>}
      <section class="grid gap-4">
        <h4 class="text-[13px] font-medium">Persona</h4>
        <label class="grid gap-1.5">
          <span class="text-xs text-muted-foreground">Name</span>
          <Input aria-label="Persona name" maxLength={PROFILE_LIMITS.name} placeholder={DEFAULT_PERSONA} value={draft.personaName} onInput={set('personaName')} onKeyDown={submitKey} />
        </label>
        <label class="grid gap-1.5">
          <span class="text-xs text-muted-foreground">Tone of voice</span>
          <Textarea class="h-20" aria-label="Tone of voice" maxLength={PROFILE_LIMITS.tone} placeholder="Warm and concise, with the occasional light joke." value={draft.tone} onInput={set('tone')} onKeyDown={submitKey} />
          <div class="flex flex-wrap gap-1.5">
            {TONES.map((t) => (
              <button key={t} type="button" class="rounded-full border px-2.5 py-0.5 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground" onClick={() => setDraft({ ...draft, tone: t })}>
                {t}
              </button>
            ))}
          </div>
        </label>
      </section>
      <section class="grid gap-4">
        <h4 class="text-[13px] font-medium">About me</h4>
        <label class="grid gap-1.5">
          <span class="text-xs text-muted-foreground">Name</span>
          <Input aria-label="Your name" maxLength={PROFILE_LIMITS.name} placeholder="What should it call you?" value={draft.userName} onInput={set('userName')} onKeyDown={submitKey} />
        </label>
        {/* Closing Settings would drop unsaved edits, so they are saved or discarded first. */}
        <Button size="sm" variant="outline" class="justify-self-start" disabled={dirty || busy} title={dirty ? 'Save or discard your changes first' : undefined} onClick={() => void restartOnboarding()}>
          Run setup again
        </Button>
        <p class="-mt-2.5 text-xs text-muted-foreground">Update your name or connect another model. Your chats and keys stay put.</p>
      </section>
      <div class="flex h-7 items-center gap-2">
        {flash ? (
          <span class="flex items-center gap-1 text-xs text-success">
            <Check size={13} class="pop" /> Saved
          </span>
        ) : (
          <>
            <Button size="sm" disabled={!dirty || busy} onClick={save}>
              {busy ? 'Saving…' : 'Save'}
            </Button>
            {dirty && <Button size="sm" variant="ghost" onClick={() => setDraft(saved)}>Discard</Button>}
            {dirty && <span class="text-xs text-muted-foreground">⌘↵ to save</span>}
          </>
        )}
      </div>
      <p class="text-xs text-muted-foreground">The tone shapes chat replies, not documents or code. Changes apply from your next message.</p>
    </div>
  )
}
