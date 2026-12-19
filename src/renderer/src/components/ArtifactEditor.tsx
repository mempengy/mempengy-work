import { BlockNoteSchema, defaultBlockSpecs } from '@blocknote/core'
import { createReactBlockSpec, useCreateBlockNote } from '@blocknote/react'
import { BlockNoteView } from '@blocknote/shadcn'
import '@blocknote/shadcn/style.css'
import { signal } from '@preact/signals'
import { useEffect, useRef, useState } from 'preact/hooks'
import { activeId, invoke } from '@/state'
import { paneOpen, paneTab } from '@/layout'
import { cn } from '@/lib/utils'
import { CommentsLayer, CommentsPanel, loadComments } from './Comments'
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

export const artifactTitle = signal<string | null>(null)
export const historyOpen = signal(false)
/** Bumped when the agent may have changed the artifact. */
export const artifactTick = signal(0)

/** Set by the mounted editor: writes any unsaved typing to the store now. */
let flush: (() => Promise<void>) | null = null
export const flushArtifact = () => flush?.() ?? Promise.resolve()

/** Current document as a .md download. */
export async function downloadArtifact() {
  const id = activeId.value
  if (!id) return
  await flushArtifact()
  const a = await invoke('artifacts:get', id)
  if (!a) return
  const url = URL.createObjectURL(new Blob([a.markdown], { type: 'text/markdown' }))
  const el = document.createElement('a')
  el.href = url
  el.download = `${a.title.replace(/[^\w .-]+/g, '').trim() || 'document'}.md`
  el.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

const ago = (t: number) => new Date(t).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })

export function ArtifactEditor({ dark }: { dark: boolean }) {
  const editor = useCreateBlockNote({ schema })
  const id = activeId.value
  const tick = artifactTick.value
  const [has, setHas] = useState(false)
  const [versions, setVersions] = useState<ArtifactVersion[]>([])
  const last = useRef('') // markdown the editor and the store agree on
  const timer = useRef<number | undefined>(undefined)
  const loadedFor = useRef<string | null>(null)
  const scroller = useRef<HTMLDivElement>(null)
  const wrap = useRef<HTMLDivElement>(null)
  const body = useRef<HTMLDivElement>(null)

  const apply = async (a: Artifact | null, reveal: 'view' | 'update' | null = null) => {
    artifactTitle.value = a?.title ?? null
    if (reveal === 'view') paneOpen.value = !!a // opening a task shows its document, or tucks the pane away
    if (a && a.markdown !== last.current && reveal === 'update') {
      paneOpen.value = true
      paneTab.value = 'artifact'
    }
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

  // Load on thread switch and whenever the agent touches the artifact.
  useEffect(() => {
    if (!id) return void apply(null)
    let dead = false
    const switched = loadedFor.current !== id
    if (switched) last.current = ''
    loadedFor.current = id
    void invoke('artifacts:get', id).then((a) => { if (!dead) void apply(a, switched ? 'view' : 'update') })
    return () => void (dead = true)
  }, [id, tick])

  useEffect(() => void loadComments(id), [id, tick])

  useEffect(() => {
    if (historyOpen.value && id) void invoke('artifacts:versions', id).then(setVersions)
  }, [historyOpen.value, id, tick])

  const save = async () => {
    clearTimeout(timer.current)
    timer.current = undefined
    if (!id || !has) return
    const md = await editor.blocksToMarkdownLossy(editor.document)
    if (md === last.current) return
    last.current = md
    await invoke('artifacts:save', id, md)
    const a = await invoke('artifacts:get', id)
    artifactTitle.value = a?.title ?? null
  }
  const onChange = () => {
    clearTimeout(timer.current)
    timer.current = window.setTimeout(() => void save(), 600)
  }
  // Typing not yet saved is written before the agent can read or change the document, and when leaving the thread.
  useEffect(() => {
    flush = async () => {
      if (timer.current !== undefined) await save()
    }
    return () => {
      const f = flush
      flush = null
      void f?.()
    }
  }, [id, has])
  useEffect(() => void scroller.current?.scrollTo({ top: 0 }), [id])

  return (
    <div ref={wrap} class="relative h-full">
      {!has && (
        <div class="enter-soft absolute inset-0 z-10 flex flex-col items-center justify-center gap-1 px-8 text-center">
          <div class="text-sm font-medium">No document yet</div>
          <div class="text-xs text-muted-foreground">Ask Pengy for a report, brief or plan and it will appear here to read and edit.</div>
        </div>
      )}
      <div ref={scroller} class={cn('scroll-y h-full transition-opacity duration-300', !has && 'pointer-events-none opacity-0')}>
        <div ref={body} class="mx-auto max-w-[680px] select-text py-6">
          <BlockNoteView editor={editor} theme={dark ? 'dark' : 'light'} className="pengy-editor" onChange={onChange} />
        </div>
      </div>
      {has && <CommentsLayer id={id} root={body} wrap={wrap} />}
      {has && <CommentsPanel id={id} root={body} />}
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
                  const a = await invoke('artifacts:restore', id, v.id)
                  historyOpen.value = false
                  last.current = ''
                  await apply(a)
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
