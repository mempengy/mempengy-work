import { CircleCheck } from 'lucide-preact'
import { signal } from '@preact/signals'
import { useEffect, useState } from 'preact/hooks'
import type { DataProgress, DataUsage, ImportPreview } from '../../../../shared/ipc'
import { api } from '@/api'
import { Button } from '../ui/button'
import { Input } from '../ui/input'
import { Modal } from '../ui/dialog'
import { errText } from './shared'
import { Alert } from '../ui/alert'
import { personaName } from '../../state'
import { theme } from '../../../../themes/active'

const CONFIRM_WORD = 'clear'

export const bytes = (n: number) => (n >= 1e9 ? `${+(n / 1e9).toFixed(1)} GB` : n >= 1e6 ? `${Math.round(n / 1e6)} MB` : n >= 1e3 ? `${Math.round(n / 1e3)} KB` : '0 MB')

function Stat({ label, value, note }: { label: string; value: string; note?: string }) {
  return (
    <div class="rounded-lg bg-muted/60 px-3.5 py-2.5">
      <div class="text-xs text-muted-foreground">{label}</div>
      <div class="mt-0.5 flex items-baseline gap-1.5">
        <span class="text-xl font-medium">{value}</span>
        {note && <span class="text-xs text-muted-foreground">{note}</span>}
      </div>
    </div>
  )
}

function ClearDialog({ open, onOpenChange, usage, onExport }: { open: boolean; onOpenChange: (o: boolean) => void; usage: DataUsage | null; onExport: () => void }) {
  const [word, setWord] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    if (open) (setWord(''), setError(''), setBusy(false))
  }, [open])
  const submit = async () => {
    if (busy) return
    if (word.trim().toLowerCase() !== CONFIRM_WORD) return setError(`Type "${CONFIRM_WORD}" to confirm.`)
    setBusy(true)
    try {
      await api.data.clear()
    } catch (e) {
      setBusy(false)
      setError(errText(e))
    }
  }
  return (
    <Modal open={open} onOpenChange={onOpenChange} title="Clear all data?" description={`This can't be undone. ${personaName()} will restart with a clean slate.`}>
      <div class="grid grid-cols-2 gap-2.5 text-xs leading-relaxed">
        <div class="rounded-lg bg-danger/10 px-3 py-2.5">
          <div class="mb-1 font-medium text-danger">Gets deleted</div>
          <ul class="list-disc pl-4">
            <li>{usage ? `${usage.chats} chats` : 'Every chat'} and their history</li>
            <li>Usage stats</li>
            <li>Artifacts and comments</li>
            <li>Files in {personaName()}'s workspaces{usage ? ` (${bytes(usage.workspaces)})` : ''}</li>
          </ul>
        </div>
        <div class="rounded-lg bg-muted/60 px-3 py-2.5">
          <div class="mb-1 font-medium">Stays</div>
          <ul class="list-disc pl-4">
            <li>Settings and API keys</li>
            <li>Memory</li>
            <li>Folders you linked from your Mac</li>
          </ul>
        </div>
      </div>
      <p class="mt-3 text-xs text-muted-foreground">
        Want a copy first?{' '}
        <button class="text-primary underline-offset-2 hover:underline" onClick={() => (onOpenChange(false), onExport())}>
          Export all data
        </button>
      </p>
      <label class="mt-4 block text-xs font-medium" for="clear-confirm">
        Type <span class="font-mono">{CONFIRM_WORD}</span> to confirm
      </label>
      <Input
        id="clear-confirm"
        class="mt-1 h-8 text-xs"
        placeholder={CONFIRM_WORD}
        autocomplete="off"
        spellcheck={false}
        value={word}
        onInput={(e) => (setWord((e.target as HTMLInputElement).value), setError(''))}
        onKeyDown={(e) => e.key === 'Enter' && void submit()}
      />
      {error && <Alert class="mt-2">{error}</Alert>}
      <div class="mt-4 flex justify-end gap-2">
        <Button variant="outline" onClick={() => onOpenChange(false)}>
          Cancel
        </Button>
        <Button variant="danger" class="border-transparent bg-danger text-on-color hover:bg-danger hover:opacity-90" onClick={() => void submit()}>
          {busy ? 'Clearing…' : 'Clear all data'}
        </Button>
      </div>
    </Modal>
  )
}

/** The export or import now running, or just ended. Kept here so closing and reopening Settings does not lose it. */
const job = signal<DataProgress | null>(null)

const date = (t: number) => new Date(t).toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' })
const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`

function ProgressRow({ p, onCancel }: { p: DataProgress; onCancel: () => void }) {
  const [started] = useState(() => Date.now())
  const [, tick] = useState(0)
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 1000)
    return () => clearInterval(t)
  }, [])
  const exporting = p.op === 'export'
  const finishing = p.stage === 'finishing'
  const pct = p.totalBytes ? Math.min(99, Math.round((p.bytes / p.totalBytes) * 100)) : 0
  const elapsed = (Date.now() - started) / 1000
  const left = elapsed > 10 && p.bytes > 0 && p.totalBytes > p.bytes ? (elapsed * (p.totalBytes - p.bytes)) / p.bytes : 0
  const eta = left ? (left < 60 ? 'Less than a minute left' : `About ${Math.round(left / 60)} min left`) : ''
  const lead = finishing ? 'Packing and checking the file' : p.phase ? `${p.phase}${p.total ? `: ${Math.min(p.done ?? 0, p.total).toLocaleString()} of ${p.total.toLocaleString()}` : ''}` : 'Starting…'
  return (
    <div class="flex items-center gap-3 rounded-lg border bg-card px-3.5 py-3">
      <div class="min-w-0 flex-1">
        <div class="text-[13px] font-medium">{p.op === 'import' && !exporting ? (p.phase === 'Checking file' ? 'Checking your file…' : 'Importing your data…') : 'Exporting your data…'}</div>
        <div class="text-xs text-muted-foreground" aria-live="polite">{lead}</div>
        <div class="mt-2 h-1 overflow-hidden rounded-full bg-muted" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={finishing ? undefined : pct} aria-label={exporting ? 'Export progress' : 'Import progress'}>
          {finishing ? <div class="h-full w-[30%] rounded-full bg-primary animate-[sweep_1.2s_ease-in-out_infinite_alternate]" /> : <div class="h-full rounded-full bg-primary transition-[width] duration-300" style={{ width: `${pct}%` }} />}
        </div>
        {!finishing && (
          <div class="mt-1.5 flex justify-between text-xs text-muted-foreground">
            <span>{p.totalBytes ? `${bytes(p.bytes)} of ${bytes(p.totalBytes)}` : ''}</span>
            <span>{eta}</span>
          </div>
        )}
      </div>
      {!(p.op === 'import' && finishing) && (
        <Button variant="outline" onClick={onCancel}>
          Cancel
        </Button>
      )}
    </div>
  )
}

function ImportDialog({ preview, onClose, onConfirm }: { preview: ImportPreview | null; onClose: () => void; onConfirm: () => void }) {
  const c = preview?.counts
  const fresh = preview && c ? c.chats - preview.existingChats : 0
  return (
    <Modal open={!!preview} onOpenChange={(o) => !o && onClose()} title="Import this export?" description={preview ? `${preview.fileName}, made ${date(preview.exportedAt)} with ${theme.brand.persona} ${preview.appVersion}.` : undefined}>
      {preview && c && (
        <>
          <ul class="list-disc space-y-0.5 pl-4 text-xs leading-relaxed">
            <li>{plural(c.chats, 'chat')}{preview.existingChats ? `, ${preview.existingChats} already here` : ''}</li>
            <li>{plural(c.artifacts, 'document')} and {plural(c.projects, 'project')}</li>
            <li>{plural(c.attachments, 'attachment')} and {plural(c.workspaceFiles, 'workspace file')}</li>
            <li>{plural(c.memoryNotes, 'memory note')}</li>
          </ul>
          <p class="mt-3 text-xs text-muted-foreground">
            {fresh > 0 ? `${plural(fresh, 'chat')} will be added.` : 'Everything in this file is already here, so nothing will be added.'} Nothing you have now is deleted or changed. {personaName()} restarts when it finishes.
          </p>
          <div class="mt-4 flex justify-end gap-2">
            <Button variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button onClick={onConfirm}>Import</Button>
          </div>
        </>
      )}
    </Modal>
  )
}

export function Data() {
  const [usage, setUsage] = useState<DataUsage | null>(null)
  const [open, setOpen] = useState(false)
  const [preview, setPreview] = useState<ImportPreview | null>(null)
  const [pickError, setPickError] = useState('')
  const p = job.value
  const busy = p?.stage === 'running' || p?.stage === 'finishing'
  useEffect(() => void api.data.usage().then(setUsage, () => {}), [p?.stage])
  useEffect(() => {
    void api.data.status().then((s) => (s && (s.stage === 'running' || s.stage === 'finishing') ? (job.value = s) : null), () => {})
    if (window.pengy) return window.pengy.onDataProgress((n) => (job.value = n))
    const h = (e: Event) => (job.value = (e as CustomEvent<DataProgress>).detail)
    window.addEventListener('fake:data-progress', h)
    return () => window.removeEventListener('fake:data-progress', h)
  }, [])

  const startExport = async () => {
    setPickError('')
    const r = await api.data.export().catch((e) => ({ op: 'export', stage: 'error', bytes: 0, totalBytes: 0, message: errText(e) }) as DataProgress)
    if (r) job.value = r
  }
  const pickImport = async () => {
    setPickError('')
    try {
      setPreview(await api.data.importPick())
    } catch (e) {
      setPickError(errText(e))
    }
  }
  const runImport = async () => {
    setPreview(null)
    job.value = { op: 'import', stage: 'running', phase: 'Checking file', bytes: 0, totalBytes: 0 }
    const r = await api.data.import().catch((e) => ({ op: 'import', stage: 'error', bytes: 0, totalBytes: 0, message: errText(e) }) as DataProgress)
    job.value = r
  }
  const cancel = () => void api.data.cancel()
  const ended = p && !busy
  const row = 'flex items-center gap-3 rounded-lg border bg-card px-3.5 py-3'

  return (
    <div class="space-y-6">
      <section>
        <div class="grid grid-cols-2 gap-2.5">
          <Stat label="Chats and history" value={usage ? bytes(usage.history) : '…'} note={usage ? `${usage.chats} chats` : undefined} />
          <Stat label="Workspace files" value={usage ? bytes(usage.workspaces) : '…'} />
        </div>
        <p class="mt-2 text-xs text-muted-foreground">Stored on this computer. Nothing is sent anywhere.</p>
      </section>
      <section>
        <h4 class="text-[13px] font-medium">Back up and restore</h4>
        <p class="mt-0.5 text-xs text-muted-foreground">Keep a copy of everything in one file, or bring a copy back. API keys are never included.</p>
        <div class="mt-3 space-y-2">
          {busy && p ? (
            <ProgressRow p={p} onCancel={cancel} />
          ) : ended && p.op === 'import' && p.stage === 'done' ? (
            <div class={row}>
              <CircleCheck size={18} class="shrink-0 text-success" />
              <div class="min-w-0 flex-1">
                <div class="text-[13px] font-medium">Import finished</div>
                <div class="text-xs text-muted-foreground">{p.message} Restarting…</div>
              </div>
            </div>
          ) : (
            <>
              {ended && p.op === 'export' && p.stage === 'done' && (
                <div class={row}>
                  <CircleCheck size={18} class="shrink-0 text-success" />
                  <div class="min-w-0 flex-1">
                    <div class="text-[13px] font-medium">Export saved</div>
                    <div class="truncate text-xs text-muted-foreground">{(p.path ?? '').split('/').pop()} · {bytes(p.bytes)}</div>
                  </div>
                </div>
              )}
              <div class={row}>
                <div class="min-w-0 flex-1">
                  <div class="text-[13px] font-medium">Export all data</div>
                  <div class="text-xs text-muted-foreground">Saves your chats, documents, projects, and workspace files to one zip you can import later.</div>
                </div>
                <Button variant="outline" onClick={() => void startExport()}>
                  {ended && p.op === 'export' && p.stage === 'error' ? 'Try again' : 'Export…'}
                </Button>
              </div>
              <div class={row}>
                <div class="min-w-0 flex-1">
                  <div class="text-[13px] font-medium">Import data</div>
                  <div class="text-xs text-muted-foreground">Adds the chats, documents, and files from an export. Nothing you have now is replaced.</div>
                </div>
                <Button variant="outline" onClick={() => void pickImport()}>
                  Choose file…
                </Button>
              </div>
              {ended && p.stage === 'error' && <Alert>{p.message}</Alert>}
              {pickError && <Alert>{pickError}</Alert>}
            </>
          )}
        </div>
      </section>
      <section>
        <h4 class="text-[13px] font-medium">Clear data</h4>
        <p class="mt-0.5 text-xs text-muted-foreground">Start over without reinstalling.</p>
        <div class={`mt-3 ${row} border-danger/30`}>
          <div class="min-w-0 flex-1">
            <div class="text-[13px] font-medium">Clear all data</div>
            <div class="text-xs text-muted-foreground">
              {busy ? 'Available when the export or import finishes.' : `Deletes every chat and project, plus the files ${personaName()} made in its workspaces. Your settings and API keys stay. This can't be undone.`}
            </div>
          </div>
          <Button variant="danger" disabled={busy} onClick={() => setOpen(true)}>
            Clear data…
          </Button>
        </div>
      </section>
      <ClearDialog open={open} onOpenChange={setOpen} usage={usage} onExport={() => void startExport()} />
      <ImportDialog preview={preview} onClose={() => setPreview(null)} onConfirm={() => void runImport()} />
    </div>
  )
}
