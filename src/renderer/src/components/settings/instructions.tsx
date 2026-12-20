import { AlertCircle, Check } from 'lucide-preact'
import { useEffect, useState } from 'preact/hooks'
import { type ProjectInstructions } from '../../../../shared/ipc'
import { baseName, settings } from '@/state'
import { cn } from '@/lib/utils'
import { Button } from '../ui/button'
import { api } from '@/api'
import { area, errText } from './shared'

export function Instructions() {
  const s = settings.value!
  const [saved, setSaved] = useState(s.instructions)
  const [draft, setDraft] = useState(s.instructions)
  const [proj, setProj] = useState<ProjectInstructions | null | undefined>(undefined)
  const [pdraft, setPdraft] = useState('')
  const [busy, setBusy] = useState<'g' | 'p' | null>(null)
  const [err, setErr] = useState('')
  const [flash, setFlash] = useState<'g' | 'p' | null>(null)
  useEffect(() => {
    void api.instructions.project().then((p) => (setProj(p), setPdraft(p?.content ?? '')))
  }, [s.workspace])
  const done = (w: 'g' | 'p') => (setFlash(w), setTimeout(() => setFlash(null), 1600))
  const saveGlobal = async () => {
    setBusy('g')
    setErr('')
    try {
      settings.value = await api.instructions.setGlobal(draft)
      setSaved(draft)
      done('g')
    } catch (e) {
      setErr(errText(e))
    } finally {
      setBusy(null)
    }
  }
  const saveProject = async () => {
    setBusy('p')
    setErr('')
    try {
      const r = await api.instructions.saveProject(pdraft)
      setProj(r)
      setPdraft(r?.content ?? pdraft)
      done('p')
    } catch (e) {
      setErr(errText(e))
    } finally {
      setBusy(null)
    }
  }
  const submitKey = (fn: () => void) => (e: KeyboardEvent) => (e.metaKey || e.ctrlKey) && e.key === 'Enter' && (e.preventDefault(), fn())
  const gDirty = draft !== saved
  const pDirty = pdraft !== (proj?.content ?? '')
  const bar = (dirty: boolean, which: 'g' | 'p', onSave: () => void, onDiscard: () => void) => (
    <div class="mt-2 flex h-7 items-center gap-2">
      {flash === which ? (
        <span class="flex items-center gap-1 text-xs text-success">
          <Check size={13} class="pop" /> Saved
        </span>
      ) : (
        <>
          <Button size="sm" disabled={!dirty || busy !== null} onClick={onSave}>
            {busy === which ? 'Saving…' : 'Save'}
          </Button>
          {dirty && (
            <Button size="sm" variant="ghost" onClick={onDiscard}>
              Discard
            </Button>
          )}
          {dirty && <span class="text-xs text-muted-foreground">⌘↵ to save</span>}
        </>
      )}
    </div>
  )
  return (
    <div class="grid gap-7">
      {err && (
        <div role="alert" class="flex items-start gap-1.5 rounded-md bg-danger/10 px-2.5 py-2 text-xs text-danger">
          <AlertCircle size={13} class="mt-px shrink-0" />
          <span class="select-text break-words">{err}</span>
        </div>
      )}
      <section>
        <div class="flex items-baseline justify-between">
          <h4 class="text-[13px] font-medium">For every chat</h4>
          <span class={cn('text-xs tabular-nums', draft.length > 20_000 ? 'text-danger' : 'text-muted-foreground')}>{draft.length.toLocaleString()} / 20,000</span>
        </div>
        <p class="mb-2 mt-0.5 text-xs text-muted-foreground">Your role, tone, and anything you would otherwise repeat. Applies in every folder.</p>
        <textarea class={cn(area, 'h-40')} aria-label="Instructions for every chat" placeholder={'I am a product manager. Keep answers short and lead with the conclusion.\nUse plain language, no jargon.\nAsk before sending anything outside this Mac.'} value={draft} onInput={(e) => setDraft((e.target as HTMLTextAreaElement).value)} onKeyDown={submitKey(saveGlobal)} />
        {bar(gDirty && draft.length <= 20_000, 'g', saveGlobal, () => setDraft(saved))}
      </section>
      <section>
        <div class="flex items-baseline justify-between">
          <h4 class="text-[13px] font-medium">For {baseName(s.workspace) ?? 'this folder'}</h4>
          {proj && <span class="text-xs text-muted-foreground">{proj.exists ? 'AGENTS.md' : 'No AGENTS.md yet'}</span>}
        </div>
        {proj === undefined ? null : proj === null ? (
          <div class="mt-2 rounded-lg border border-dashed px-4 py-6 text-center text-xs text-muted-foreground">Link a folder to the active project to edit its AGENTS.md file. Non-folder project instructions can be edited in Project settings.</div>
        ) : (
          <>
            <p class="mb-2 mt-0.5 text-xs text-muted-foreground">
              Rules for this project, such as conventions or how to run things. Saved as <code class="rounded-sm bg-muted px-1">AGENTS.md</code> in the folder, so it travels with the project and other tools can read it too.
            </p>
            <textarea class={cn(area, 'h-36')} aria-label="Instructions for this folder" placeholder={'Use TypeScript strict mode.\nRun npm test before saying a change is done.\nNever edit files under /generated.'} value={pdraft} onInput={(e) => setPdraft((e.target as HTMLTextAreaElement).value)} onKeyDown={submitKey(saveProject)} />
            {bar(pDirty && pdraft.length <= 20_000, 'p', saveProject, () => setPdraft(proj.content))}
          </>
        )}
      </section>
      <p class="text-xs text-muted-foreground">Your current request always comes first. Changes apply from your next message.</p>
    </div>
  )
}
