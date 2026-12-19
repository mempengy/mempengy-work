import { BlockNoteSchema, defaultBlockSpecs } from '@blocknote/core'
import { createReactBlockSpec, useCreateBlockNote } from '@blocknote/react'
import { BlockNoteView } from '@blocknote/shadcn'
import '@blocknote/shadcn/style.css'
import { signal } from '@preact/signals'
import { useEffect, useRef, useState } from 'preact/hooks'
import { activeId, invoke } from '@/state'
import { markSeen } from '@/docs'
import { cn } from '@/lib/utils'
import { CommentsLayer, CommentsPanel, currentDoc, loadComments } from './Comments'
import type { Artifact, ArtifactVersion } from '../../../shared/ipc'

// Custom block: a bar chart the agent can insert (data is a JSON string prop).
const PriceChart = createReactBlockSpec(
  {
    type: 'priceChart',
    propSchema: { title: { default: 'Chart' }, data: { default: '[]' } },
    content: 'none'
  },
  {
    render: (props) => {
      const rows: [string, number][] = JSON.parse(props.block.props.data)
      const max = Math.max(...rows.map((r) => r[1]), 1)
      return (
        <div class="my-1 w-full rounded-lg border bg-card p-4" contentEditable={false}>
          <div class="mb-3 text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
            {props.block.props.title}
          </div>
          <div class="space-y-2.5">
            {rows.map(([name, v], i) => (
              <div key={name} class="flex items-center gap-3">
                <span class="w-14 text-xs text-muted-foreground">{name}</span>
                <div class="h-5 flex-1 overflow-hidden rounded bg-muted">
                  <div
                    class="h-full origin-left rounded bg-primary/80"
                    style={{ width: `${(v / (max * 1.25)) * 100}%`, animation: `grow-x 0.9s ${300 + i * 150}ms var(--ease) both` }}
                  />
                </div>
                <span class="w-8 text-right font-mono text-xs">${v}</span>
              </div>
            ))}
          </div>
        </div>
      )
    }
  }
)

const schema = BlockNoteSchema.create({
  blockSpecs: { ...defaultBlockSpecs, priceChart: PriceChart() }
})

export const historyOpen = signal(false)
/** Bumped when the agent may have changed an artifact. */
export const artifactTick = signal(0)

/** Set by the mounted editor: writes any unsaved typing to the store now. */
let flush: (() => Promise<void>) | null = null
export const flushArtifact = () => flush?.() ?? Promise.resolve()

/** The document being shown as a .md download. */
export async function downloadArtifact() {
  const id = activeId.value
  if (!id) return
  await flushArtifact()
  const a = await invoke('artifacts:get', id, currentDoc.value ?? undefined)
  if (!a) return
  const url = URL.createObjectURL(new Blob([a.markdown], { type: 'text/markdown' }))
  const el = document.createElement('a')
  el.href = url
  el.download = `${a.title.replace(/[^\w .-]+/g, '').trim() || 'document'}.md`
  el.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

const ago = (t: number) => new Date(t).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })

/** Shows one document, the one in the active tab. Switching tabs swaps the content; unsaved typing is saved first. */
export function ArtifactEditor({ dark, docId }: { dark: boolean; docId: number }) {
  const editor = useCreateBlockNote({ schema })
  const id = activeId.value
  const tick = artifactTick.value
  const [has, setHas] = useState(false)
  const [versions, setVersions] = useState<ArtifactVersion[]>([])
  const last = useRef('') // markdown the editor and the store agree on
  const shownFor = useRef('')
  const timer = useRef<number | undefined>(undefined)
  const scroller = useRef<HTMLDivElement>(null)
  const wrap = useRef<HTMLDivElement>(null)
  const body = useRef<HTMLDivElement>(null)

  const show = async (a: Artifact | null) => {
    currentDoc.value = a?.id ?? null
    setHas(!!a)
    if (!a) {
      last.current = ''
      editor.replaceBlocks(editor.document, [{ type: 'paragraph' }])
      return
    }
    if (a.markdown === last.current) return
    last.current = a.markdown
    editor.replaceBlocks(editor.document, await editor.tryParseMarkdownToBlocks(a.markdown))
  }

  // Load when the task or document changes, and whenever the agent touches the documents.
  useEffect(() => {
    if (!id) return void show(null)
    let dead = false
    const key = `${id}:${docId}`
    if (shownFor.current !== key) {
      shownFor.current = key
      last.current = ''
    }
    void invoke('artifacts:get', id, docId).then((a) => { if (!dead) void show(a) })
    return () => void (dead = true)
  }, [id, docId, tick])

  useEffect(() => void loadComments(id, docId), [id, docId, tick])

  useEffect(() => {
    if (historyOpen.value && id) void invoke('artifacts:versions', id, docId).then(setVersions)
  }, [historyOpen.value, id, docId, tick])

  const save = async () => {
    clearTimeout(timer.current)
    timer.current = undefined
    if (!id || !has) return
    const md = await editor.blocksToMarkdownLossy(editor.document)
    if (md === last.current) return
    last.current = md
    await invoke('artifacts:save', id, docId, md)
    markSeen(await invoke('artifacts:list', id)) // the title may have followed the first heading
  }
  const onChange = () => {
    clearTimeout(timer.current)
    timer.current = window.setTimeout(() => void save(), 600)
  }
  // Typing not yet saved is written before the agent can read or change the document, and when leaving the document or task.
  useEffect(() => {
    flush = async () => {
      if (timer.current !== undefined) await save()
    }
    return () => {
      const f = flush
      flush = null
      void f?.()
    }
  }, [id, docId, has])
  useEffect(() => void scroller.current?.scrollTo({ top: 0 }), [id, docId])

  return (
    <div ref={wrap} class="relative h-full">
      {!has && (
        <div class="enter-soft absolute inset-0 z-10 flex flex-col items-center justify-center gap-1 px-8 text-center">
          <div class="text-sm font-medium">This document is gone</div>
          <div class="text-xs text-muted-foreground">Close this tab.</div>
        </div>
      )}
      <div ref={scroller} class={cn('scroll-y h-full transition-opacity duration-300', !has && 'pointer-events-none opacity-0')}>
        <div ref={body} class="mx-auto max-w-[680px] select-text py-6">
          <BlockNoteView editor={editor} theme={dark ? 'dark' : 'light'} className="pengy-editor" onChange={onChange} />
        </div>
      </div>
      {has && <CommentsLayer id={id} doc={docId} root={body} wrap={wrap} />}
      {has && <CommentsPanel id={id} doc={docId} root={body} />}
      {historyOpen.value && (
        <div class="enter-soft absolute right-3 top-2 z-20 w-64 rounded-lg border bg-popover p-1 shadow-lg">
          <div class="px-2 py-1.5 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">Earlier versions</div>
          {versions.length === 0 && <div class="px-2 py-2 text-xs text-muted-foreground">No earlier versions yet.</div>}
          <div class="max-h-64 overflow-auto">
            {versions.map((v) => (
              <button
                key={v.id}
                class="flex w-full items-center justify-between rounded-md px-2 py-1.5 text-left text-xs transition-colors hover:bg-accent"
                onClick={async () => {
                  if (!id) return
                  const a = await invoke('artifacts:restore', id, docId, v.id)
                  historyOpen.value = false
                  last.current = ''
                  await show(a)
                }}
              >
                <span>Version {v.version}</span>
                <span class="text-muted-foreground">{ago(v.at)}</span>
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}
