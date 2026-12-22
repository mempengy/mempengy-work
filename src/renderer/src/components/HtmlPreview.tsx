import { signal } from '@preact/signals'
import { ArtifactMeta } from './ArtifactMeta'
import { useEffect, useMemo, useState } from 'preact/hooks'
import { Code2, Eye, Maximize2, Monitor, Smartphone, Tablet } from 'lucide-preact'
import { activeId } from '@/state'
import { markSeen } from '@/docs'
import { artifactTick } from './editor-state'
import { buildMockupSrcDoc, HTML_VIEWPORT_WIDTH, type HtmlViewport } from '../../../shared/html'
import type { Artifact, ArtifactVersion } from '../../../shared/ipc'
import { cn } from '@/lib/utils'
import { api } from '@/api'
import { copy } from '../../../themes/active'

export const htmlHistoryOpen = signal(false)

/** Download the active HTML mockup artifact as a standalone .html file. */
export async function downloadHtml(docId: number) {
  const id = activeId.value
  if (!id) return
  const a = await api.artifacts.get(id, docId)
  if (!a) return
  const url = URL.createObjectURL(new Blob([buildMockupSrcDoc(a.markdown)], { type: 'text/html' }))
  const el = document.createElement('a')
  el.href = url
  el.download = `${a.title.replace(/[^\w .-]+/g, '').trim() || 'canvas'}.html`
  el.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

const VIEWPORTS: { id: HtmlViewport; label: string; icon: typeof Monitor }[] = [
  { id: 'full', label: copy.common.full, icon: Maximize2 },
  { id: 'desktop', label: '1280', icon: Monitor },
  { id: 'tablet', label: '768', icon: Tablet },
  { id: 'mobile', label: '390', icon: Smartphone }
]

/**
 * Sandboxed HTML/CSS/SVG/JS mockup preview for `kind: 'html'` artifacts.
 * Renders inside `<iframe sandbox="allow-scripts">` (NO `allow-same-origin`) with an injected strict CSP
 * so untrusted markup cannot access the Electron app origin or reach the network.
 */
export function HtmlPreview({ docId }: { docId: number }) {
  const tid = activeId.value
  const tick = artifactTick.value
  const showHistory = htmlHistoryOpen.value
  const [artifact, setArtifact] = useState<Artifact | null>(null)
  const [mode, setMode] = useState<'preview' | 'code'>('preview')
  const [viewport, setViewport] = useState<HtmlViewport>('full')
  const [draft, setDraft] = useState('')
  const [versions, setVersions] = useState<ArtifactVersion[]>([])
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (!tid) return
    let dead = false
    void api.artifacts.get(tid, docId).then((a) => {
      if (dead || !a) return
      setArtifact(a)
      setDraft(a.markdown)
    })
    return () => void (dead = true)
  }, [tid, docId, tick])

  useEffect(() => {
    if (!tid || !showHistory) return
    let dead = false
    void api.artifacts.versions(tid, docId).then((v) => !dead && setVersions(v))
    return () => void (dead = true)
  }, [tid, docId, showHistory, artifact?.version])

  useEffect(() => {
    if (!tid || !artifact || mode !== 'code' || draft === artifact.markdown) return
    const timer = setTimeout(() => {
      setSaving(true)
      void api.artifacts.save(tid, artifact.id, draft)
        .then(async () => {
          const saved = await api.artifacts.get(tid, artifact.id)
          if (saved) setArtifact(saved)
          markSeen(await api.artifacts.list(tid))
        })
        .finally(() => setSaving(false))
    }, 600)
    return () => clearTimeout(timer)
  }, [draft, mode, tid, artifact])

  const srcDoc = useMemo(() => (artifact ? buildMockupSrcDoc(artifact.markdown) : ''), [artifact?.markdown])
  const width = HTML_VIEWPORT_WIDTH[viewport]

  const restore = async (versionId: number) => {
    if (!tid || !artifact) return
    const next = await api.artifacts.restore(tid, artifact.id, versionId)
    if (next) {
      setArtifact(next)
      setDraft(next.markdown)
      markSeen(await api.artifacts.list(tid))
    }
    htmlHistoryOpen.value = false
  }

  return (
    <div class="relative flex h-full flex-col">
      <div class="flex h-9 shrink-0 items-center justify-between gap-2 border-b bg-muted/30 px-3">
        <div class="flex items-center gap-1">
          <button
            type="button"
            onClick={() => setMode('preview')}
            class={cn('inline-flex cursor-pointer items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium transition-colors', mode === 'preview' ? 'bg-background text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground')}
          >
            <Eye size={12} />{copy.common.preview}</button>
          <button
            type="button"
            onClick={() => setMode('code')}
            class={cn('inline-flex cursor-pointer items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium transition-colors', mode === 'code' ? 'bg-background text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground')}
          >
            <Code2 size={12} />{copy.common.source}</button>
        </div>

        {mode === 'preview' && (
          <div class="flex items-center gap-0.5 rounded-md border bg-background/60 p-0.5">
            {VIEWPORTS.map((vp) => {
              const Icon = vp.icon
              return (
                <button
                  key={vp.id}
                  type="button"
                  title={vp.label}
                  onClick={() => setViewport(vp.id)}
                  class={cn('inline-flex cursor-pointer items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-medium transition-colors', viewport === vp.id ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:text-foreground')}
                >
                  <Icon size={11} />
                  <span class="hidden sm:inline">{vp.label}</span>
                </button>
              )
            })}
          </div>
        )}

        <div class="flex min-w-0 flex-1 justify-end">
          {saving ? <span class="text-[11px] text-muted-foreground">{copy.common.saving}</span> : <ArtifactMeta docId={docId} align="end" />}
        </div>
      </div>

      <div class="min-h-0 flex-1 overflow-auto bg-muted/40">
        {!artifact && <div class="py-10 text-center text-xs text-muted-foreground">{copy.common.loading}</div>}
        {artifact && mode === 'preview' && (
          <div class={cn('flex h-full min-h-[300px] w-full justify-center', width ? 'p-4' : 'p-0')}>
            <iframe
              key={`${artifact.id}_${artifact.version}`}
              title={artifact.title}
              sandbox="allow-scripts"
              referrerPolicy="no-referrer"
              srcDoc={srcDoc}
              style={width ? { width: `${width}px`, maxWidth: '100%' } : { width: '100%' }}
              class={cn('h-full border-0 bg-paper', width && 'rounded-lg border shadow-md')}
            />
          </div>
        )}
        {artifact && mode === 'code' && (
          <textarea
            value={draft}
            spellcheck={false}
            onInput={(e) => setDraft((e.target as HTMLTextAreaElement).value)}
            class="h-full min-h-[300px] w-full resize-none bg-background p-4 font-mono text-xs outline-none"
          />
        )}
      </div>

      {showHistory && (
        <div class="absolute inset-y-0 right-0 z-20 flex w-64 flex-col border-l bg-background shadow-lg">
          <div class="flex items-center justify-between border-b px-3 py-2 text-xs font-medium">
            <span>{copy.common.history.title}</span>
            <button type="button" class="cursor-pointer text-muted-foreground hover:text-foreground" onClick={() => (htmlHistoryOpen.value = false)}>{copy.common.close}</button>
          </div>
          <div class="scroll-y flex-1 space-y-1 p-2">
            {versions.length === 0 && <div class="p-2 text-xs text-muted-foreground">{copy.common.history.none}</div>}
            {versions.map((v) => (
              <button
                key={v.id}
                type="button"
                onClick={() => void restore(v.id)}
                class="flex w-full cursor-pointer flex-col rounded-md px-2.5 py-2 text-left text-xs hover:bg-accent"
              >
                <span class="font-medium">{copy.common.versionN(v.version)}</span>
                <span class="text-[11px] text-muted-foreground">{new Date(v.at).toLocaleString()}</span>
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}
