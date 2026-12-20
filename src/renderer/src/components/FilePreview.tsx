import { ExternalLink, FileText, FolderOpen } from 'lucide-preact'
import { useEffect, useRef, useState } from 'preact/hooks'
import { filesTick } from '@/agent'
import { activeId } from '@/state'
import { dropDanglingParts } from '../../../shared/ooxml'
import { Button } from './ui/button'
import { Alert } from './ui/alert'
import { api } from '@/api'

export const PREVIEWABLE = /\.(pptx|docx)$/i
const errText = (e: unknown) => String((e as Error)?.message ?? e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
const size = (n: number) => (n > 1_000_000 ? `${(n / 1_000_000).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1000))} KB`)

/** A file from the workspace, drawn in the pane. Word and PowerPoint files are rendered here; others offer to open in their own app. */
export function FilePreview({ path }: { path: string }) {
  const [file, setFile] = useState<{ name: string; size: number; mtime: number; bytes: Uint8Array } | null>(null)
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState('')
  const host = useRef<HTMLDivElement>(null)
  const box = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(0)
  const tick = filesTick.value
  const id = activeId.value ?? undefined

  useEffect(() => {
    let dead = false
    api.files.read(path, id).then(
      (f) => !dead && (setErr(''), setFile((old) => (old && old.mtime === f.mtime && old.size === f.size ? old : f))),
      (e) => !dead && setErr(errText(e))
    )
    return () => void (dead = true)
  }, [path, id, tick])

  useEffect(() => {
    const el = box.current
    if (!el) return
    let t: ReturnType<typeof setTimeout>
    const ro = new ResizeObserver(() => {
      clearTimeout(t)
      t = setTimeout(() => setWidth((w) => (Math.abs(w - el.clientWidth) > 24 ? el.clientWidth : w)), 150)
    })
    ro.observe(el)
    setWidth(el.clientWidth)
    return () => (clearTimeout(t), ro.disconnect())
  }, [])

  const canShow = PREVIEWABLE.test(path)
  const initialWidth = useRef(width)
  initialWidth.current = width
  useEffect(() => {
    const el = host.current
    if (!el || !file || !canShow || initialWidth.current < 100) return
    let dead = false
    el.replaceChildren()
    setBusy('Drawing…')
    const buf = file.bytes.buffer.slice(file.bytes.byteOffset, file.bytes.byteOffset + file.bytes.byteLength) as ArrayBuffer
    const run = async () => {

      if (/\.pptx$/i.test(path)) {
        const { init } = await import('pptx-preview')
        const w = Math.min(initialWidth.current - 32, 1100)
        const p = init(el, { width: w, height: Math.round((w * 9) / 16), mode: 'list' } as any)
        await p.preview(buf);


      } else {
        const { renderAsync } = await import('docx-preview')
        await renderAsync(buf, el, undefined, { className: 'docx', inWrapper: true, breakPages: true, ignoreLastRenderedPageBreak: true })
        // Pages are as wide as paper; shrink them to fit a narrow pane.
        const wrap = el.querySelector<HTMLElement>('.docx-wrapper')
        const page = wrap?.querySelector<HTMLElement>('section')
        const pw = page?.offsetWidth ?? 816
        wrap?.style.setProperty('zoom', String(Math.min(1, (initialWidth.current - 32) / pw)))
      }
    }
    run().then(
      () => !dead && (setBusy(''), setErr('')),
      (e) => !dead && (setBusy(''), setErr(`This file could not be drawn here (${errText(e).slice(0, 100)}). Open it in its own app instead.`))
    )
    return () => void (dead = true)
  }, [file, path, canShow, width >= 100])

  // Resizing the pane only rescales the already-rendered preview instead of re-parsing the file.
  useEffect(() => {
    const el = host.current
    if (!el || width < 100) return
    const wrap = el.querySelector<HTMLElement>('.docx-wrapper')
    if (wrap) {
      const page = wrap.querySelector<HTMLElement>('section')
      const pw = page?.offsetWidth ?? 816
      wrap.style.setProperty('zoom', String(Math.min(1, (width - 32) / pw)))
    }
  }, [width])

  const open = (what: 'files:open' | 'files:reveal') => void (what === 'files:open' ? api.files.open(path, id) : api.files.reveal(path, id)).catch((e) => setErr(errText(e)))
  return (
    <div class="flex h-full flex-col">
      <div class="flex h-10 shrink-0 items-center gap-2 border-b px-3 text-xs">
        <FileText size={14} class="shrink-0 text-muted-foreground" />
        <span class="min-w-0 flex-1 truncate font-medium" title={path}>{file?.name ?? path}</span>
        {file && <span class="shrink-0 text-muted-foreground">{busy || size(file.size)}</span>}
        <Button size="sm" variant="ghost" onClick={() => open('files:open')} title="Open in the app that handles this file">
          <ExternalLink size={13} /> Open
        </Button>
        <Button size="icon" variant="ghost" aria-label="Show in Finder" title="Show in Finder" onClick={() => open('files:reveal')}>
          <FolderOpen size={14} />
        </Button>
      </div>
      <div ref={box} class="scroll-y min-h-0 flex-1 bg-muted/40">
        {err && (
          <Alert icon={false} class="m-3">{err}</Alert>
        )}
        {!canShow && !err && file && (
          <div class="flex h-full flex-col items-center justify-center gap-3 px-8 text-center">
            <div class="text-[13px] font-medium">{file.name}</div>
            <div class="max-w-xs text-xs text-muted-foreground">Mempengy cannot show this kind of file here yet.</div>
            <Button size="sm" variant="outline" onClick={() => open('files:open')}>
              Open it
            </Button>
          </div>
        )}
        {canShow && !file && !err && <div class="py-10 text-center text-xs text-muted-foreground">Loading…</div>}
        <div ref={host} class="file-preview mx-auto flex flex-col items-center gap-3 p-4" />
      </div>
    </div>
  )
}
