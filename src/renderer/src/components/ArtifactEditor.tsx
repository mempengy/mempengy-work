import { BlockNoteSchema, defaultBlockSpecs } from '@blocknote/core'
import { Plugin, PluginKey } from 'prosemirror-state'
import { Decoration, DecorationSet } from 'prosemirror-view'
import { createReactBlockSpec, useCreateBlockNote } from '@blocknote/react'
import { BlockNoteView } from '@blocknote/shadcn'
import '@blocknote/shadcn/style.css'
import { signal } from '@preact/signals'
import { useEffect, useRef, useState } from 'preact/hooks'
import { activeId, invoke } from '@/state'
import { markSeen } from '@/docs'
import { draft, stateOf } from '@/agent'
import { PENDING, fillSection, pendingCount } from '../../../shared/outline'
import { flowLinkMarker, parseFlowLink } from '../../../shared/flow'
import { cn } from '@/lib/utils'
import { CommentsLayer, CommentsPanel, currentDoc, loadComments } from './Comments'
import { MermaidDiagram } from './MermaidDiagram'
import { FlowLinkCard } from './FlowLinkCard'
import { A2UISurfaceView, A2UISkeleton } from './A2UISurfaceView'
import { A2UILinkCard } from './A2UILinkCard'
import { HtmlLinkCard } from './HtmlLinkCard'
import { a2uiLinkMarker, parseA2UILink } from '../../../shared/a2ui'
import { htmlLinkMarker, parseHtmlLink } from '../../../shared/html'
import type { Artifact, ArtifactVersion } from '../../../shared/ipc'

const editorDark = signal(false)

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

// Custom block: fenced ```mermaid code block rendered inline, round-tripped back to ```mermaid on save.
const MermaidBlock = createReactBlockSpec(
  {
    type: 'mermaid',
    propSchema: { code: { default: '' } },
    content: 'none'
  },
  {
    render: (props) => <MermaidDiagram code={props.block.props.code} dark={editorDark.value} />
  }
)

// Custom block: clickable link card to a separate interactive flow artifact (`[[flow:<id>|<title>]]`).
const FlowLinkBlock = createReactBlockSpec(
  {
    type: 'flowLink',
    propSchema: { flowId: { default: '' }, title: { default: '' } },
    content: 'none'
  },
  {
    render: (props) => <FlowLinkCard flowId={Number(props.block.props.flowId)} title={props.block.props.title} />
  }
)

// Custom block: fenced ```a2ui JSON code block rendered inline inside docs.
const A2UIBlock = createReactBlockSpec(
  {
    type: 'a2ui',
    propSchema: { code: { default: '' } },
    content: 'none'
  },
  {
    render: (props) => <A2UISurfaceView code={props.block.props.code} inline pending={docStreaming.value} />
  }
)

// Custom block: clickable link card to a separate A2UI artifact (`[[a2ui:<id>|<title>]]`).
const A2UILinkBlock = createReactBlockSpec(
  {
    type: 'a2uiLink',
    propSchema: { a2uiId: { default: '' }, title: { default: '' } },
    content: 'none'
  },
  {
    render: (props) => <A2UILinkCard a2uiId={Number(props.block.props.a2uiId)} title={props.block.props.title} />
  }
)

// Custom block: clickable link card to a separate HTML mockup artifact (`[[html:<id>|<title>]]`).
const HtmlLinkBlock = createReactBlockSpec(
  {
    type: 'htmlLink',
    propSchema: { htmlId: { default: '' }, title: { default: '' } },
    content: 'none'
  },
  {
    render: (props) => <HtmlLinkCard htmlId={Number(props.block.props.htmlId)} title={props.block.props.title} />
  }
)

const schema = BlockNoteSchema.create({
  blockSpecs: { ...defaultBlockSpecs, priceChart: PriceChart(), mermaid: MermaidBlock(), flowLink: FlowLinkBlock(), a2ui: A2UIBlock(), a2uiLink: A2UILinkBlock(), htmlLink: HtmlLinkBlock() }
})

export const historyOpen = signal(false)
/** Bumped when the agent may have changed an artifact. */
export const artifactTick = signal(0)
/** True while an artifact section is streaming in; streamed ```a2ui blocks show a loading skeleton instead of a parse error. */
export const docStreaming = signal(false)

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

const sig = (b: any): string => JSON.stringify([b.type, b.props, b.content, (b.children ?? []).map(sig)])

/** A block that just changed, and how much of its text was already there (that part is not faded again). */
interface Changed {
  id: string
  from: number
  plain: boolean // flowing text we can fade word by word; tables, code and the like are not
}

const textOf = (b: any): string | null => (Array.isArray(b?.content) ? b.content.map((c: any) => (typeof c.text === 'string' ? c.text : c.content ? textOf({ content: c.content }) : '')).join('') : null)

/** Convert markdown-parsed blocks so ```mermaid, ```a2ui, [[flow:...]], [[a2ui:...]], and [[html:...]] render as custom blocks. */
function blocksIn(blocks: any[]): any[] {
  return blocks.map((b) => {
    const children = Array.isArray(b.children) && b.children.length ? blocksIn(b.children) : b.children
    if (b.type === 'codeBlock') {
      const lang = String(b.props?.language ?? '').toLowerCase()
      if (lang === 'mermaid') return { type: 'mermaid', props: { code: textOf(b) ?? '' }, children }
      if (lang === 'a2ui') return { type: 'a2ui', props: { code: textOf(b) ?? '' }, children }
    }
    if (b.type === 'paragraph') {
      const txt = textOf(b) ?? ''
      const flowLink = parseFlowLink(txt)
      if (flowLink) return { type: 'flowLink', props: { flowId: String(flowLink.id), title: flowLink.title }, children }
      const a2uiLink = parseA2UILink(txt)
      if (a2uiLink) return { type: 'a2uiLink', props: { a2uiId: String(a2uiLink.id), title: a2uiLink.title }, children }
      const htmlLink = parseHtmlLink(txt)
      if (htmlLink) return { type: 'htmlLink', props: { htmlId: String(htmlLink.id), title: htmlLink.title }, children }
    }
    return children !== b.children ? { ...b, children } : b
  })
}

/** Convert custom blocks back to standard blocks so blocksToMarkdownLossy preserves them losslessly. */
function blocksOut(blocks: any[]): any[] {
  return blocks.map((b) => {
    const children = Array.isArray(b.children) && b.children.length ? blocksOut(b.children) : b.children
    if (b.type === 'mermaid') {
      return { type: 'codeBlock', props: { language: 'mermaid' }, content: [{ type: 'text', text: String(b.props?.code ?? ''), styles: {} }], children }
    }
    if (b.type === 'a2ui') {
      return { type: 'codeBlock', props: { language: 'a2ui' }, content: [{ type: 'text', text: String(b.props?.code ?? ''), styles: {} }], children }
    }
    if (b.type === 'flowLink') {
      const id = Number(b.props?.flowId)
      const text = id > 0 ? flowLinkMarker(id, b.props?.title) : ''
      return { type: 'paragraph', content: [{ type: 'text', text, styles: {} }], children }
    }
    if (b.type === 'a2uiLink') {
      const id = Number(b.props?.a2uiId)
      const text = id > 0 ? a2uiLinkMarker(id, b.props?.title) : ''
      return { type: 'paragraph', content: [{ type: 'text', text, styles: {} }], children }
    }
    if (b.type === 'htmlLink') {
      const id = Number(b.props?.htmlId)
      const text = id > 0 ? htmlLinkMarker(id, b.props?.title) : ''
      return { type: 'paragraph', content: [{ type: 'text', text, styles: {} }], children }
    }
    return children !== b.children ? { ...b, children } : b
  })
}

const toMarkdown = (editor: any): Promise<string> => editor.blocksToMarkdownLossy(blocksOut(editor.document))

/**
 * Bring the editor to new markdown by replacing only the blocks that changed, so the cursor, selection and
 * scroll stay where they are while the agent writes. Returns the blocks that changed, for the fade-in.
 */
async function applyMarkdown(editor: any, md: string, stale: () => boolean): Promise<Changed[] | null> {
  const next: any[] = blocksIn(await editor.tryParseMarkdownToBlocks(md))
  if (stale()) return null // a newer version arrived while this one was being parsed
  const cur: any[] = editor.document
  let a = 0
  while (a < cur.length && a < next.length && sig(cur[a]) === sig(next[a])) a++
  let b = 0
  while (b < cur.length - a && b < next.length - a && sig(cur[cur.length - 1 - b]) === sig(next[next.length - 1 - b])) b++
  const oldMid = cur.slice(a, cur.length - b)
  const newMid = next.slice(a, next.length - b)
  if (!oldMid.length && !newMid.length) return []
  if (oldMid.length) editor.replaceBlocks(oldMid, newMid.length ? newMid : [{ type: 'paragraph' }])
  else editor.insertBlocks(newMid, cur[a - 1], 'after')
  return editor.document.slice(a, a + newMid.length).map((blk: any, i: number): Changed => {
    const now = textOf(newMid[i])
    const was = textOf(oldMid[i])
    return { id: blk.id, plain: now !== null, from: now !== null && was && now.startsWith(was) && newMid[i].type === oldMid[i].type ? was.length : 0 }
  })
}

// New words fade in like the chat's streamed text. The fade is a ProseMirror decoration, so the editor owns the DOM it lives in.
const fadeKey = new PluginKey<DecorationSet>('fade')
const fadePlugin = new Plugin<DecorationSet>({
  key: fadeKey,
  state: {
    init: () => DecorationSet.empty,
    apply: (tr, set) => (tr.getMeta(fadeKey) as DecorationSet | undefined) ?? set.map(tr.mapping, tr.doc)
  },
  props: { decorations: (state) => fadeKey.getState(state) }
})

/** Fade in the words of `changed` blocks that were not already on screen. */
function fadeWords(editor: any, changed: Changed[]) {
  const view = editor.prosemirrorView
  if (!view) return
  if (!view.state.plugins.includes(fadePlugin)) view.updateState(view.state.reconfigure({ plugins: [...view.state.plugins, fadePlugin] }))
  const want = new Map(changed.filter((c) => c.plain).map((c) => [c.id, c.from]))
  const decos: Decoration[] = []
  view.state.doc.descendants((node: any, pos: number) => {
    if (node.type.name !== 'blockContainer') return true
    const from = want.get(node.attrs.id)
    if (from === undefined) return false
    const content = node.firstChild
    if (!content || !content.isTextblock) return false
    const start = pos + 2 // inside the container, inside its text block
    const text: string = content.textContent
    if (text.length !== content.content.size) return false // inline nodes in the way: skip rather than mis-place
    for (const m of text.slice(from).matchAll(/\S+/g)) decos.push(Decoration.inline(start + from + m.index!, start + from + m.index! + m[0].length, { class: 'tok-in' }))
    return false
  })
  view.dispatch(view.state.tr.setMeta(fadeKey, DecorationSet.create(view.state.doc, decos)).setMeta('addToHistory', false))
}

interface Mark { top: number; left: number; width: number; height: number; intent: string }

/**
 * Where the pending-section markers are on screen. Read only: the editor's own DOM is never touched, because
 * ProseMirror rebuilds nodes whose attributes it did not set, which would loop with anything that writes there.
 */
function findMarks(root: HTMLElement | null): Mark[] {
  if (!root) return []
  const only = new RegExp(`^${PENDING.source}$`)
  const base = root.getBoundingClientRect()
  const out: Mark[] = []
  for (const el of root.querySelectorAll<HTMLElement>('.bn-inline-content')) {
    const m = (el.textContent ?? '').trim().match(only)
    if (!m) continue
    const r = el.getBoundingClientRect()
    out.push({ top: Math.round(r.top - base.top), left: Math.round(r.left - base.left), width: Math.round(el.closest('.bn-block-content')?.getBoundingClientRect().width ?? r.width), height: Math.max(28, Math.round(r.height)), intent: m[1] || 'to be written' })
  }
  return out
}

const ago = (t: number) => new Date(t).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })

/** Shows one document, the one in the active tab. Switching tabs swaps the content; unsaved typing is saved first. */
export function ArtifactEditor({ dark, docId }: { dark: boolean; docId: number }) {
  editorDark.value = dark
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
  const streaming = useRef(false) // a draft section has been laid over the document since the last real load
  const base = useRef('') // the stored markdown, which a streamed section is laid over
  const seq = useRef(0) // orders concurrent loads so an older one never lands after a newer one
  const manual = useRef(false) // the user scrolled by hand, so stop following the agent
  const [pending, setPending] = useState(0)
  const [marks, setMarks] = useState<Mark[]>([])
  const measure = () => {
    const next = findMarks(body.current)
    setMarks((cur) => (JSON.stringify(cur) === JSON.stringify(next) ? cur : next))
  }
  const writing = stateOf(id ?? '').status === 'running'

  const show = async (a: Artifact | null) => {
    currentDoc.value = a?.id ?? null
    setHas(!!a)
    if (!a) {
      last.current = ''
      editor.replaceBlocks(editor.document, [{ type: 'paragraph' }])
      return
    }
    base.current = a.markdown
    if (a.markdown === last.current) return
    const first = !last.current
    const mine = ++seq.current
    last.current = a.markdown
    setPending(pendingCount(a.markdown))
    const changed = await applyMarkdown(editor, a.markdown, () => mine !== seq.current)
    if (changed === null) return
    const streamed = streaming.current
    streaming.current = false
    docStreaming.value = false
    // What the editor now holds counts as saved, so applying the agent's text never saves back over a newer write.
    last.current = await toMarkdown(editor)
    requestAnimationFrame(() => {
      measure()
      if (first || !changed.length) return
      fadeWords(editor, changed)
      // Text that streamed in has already faded; only blocks that arrive whole (and tables, code) get the block fade.
      const whole = changed.filter((c) => !c.plain || !streamed)
      const els = whole.map((c) => body.current?.querySelector<HTMLElement>(`[data-id="${c.id}"]`)).filter(Boolean) as HTMLElement[]
      if (!streamed) {
        for (const el of els.filter((_, i) => !whole[i].plain)) {
          el.classList.add('fresh-block')
          setTimeout(() => el.classList.remove('fresh-block'), 1400)
        }
      }
      // Follow the writing unless the user has scrolled on their own.
      if (!manual.current && !streamed) els[0]?.scrollIntoView({ block: 'center', behavior: 'smooth' })
    })
  }

  // A section the agent is still writing: lay its text so far over the stored document. Never saved; the finished write replaces it.
  const d = draft.value
  useEffect(() => {
    if (!d) {
      docStreaming.value = false // the section write ended; blocks that failed to parse now show their error
      return
    }
    if (d.threadId !== id || (d.artifactId && d.artifactId !== docId) || !base.current) return
    // Only whole words are shown, as in the chat; the last, possibly half-typed word waits for the next update.
    const text = d.markdown.replace(/\S+$/, '')
    if (!text.trim()) return
    let md: string
    try {
      md = fillSection(base.current, d.heading, text)
    } catch {
      return // the heading is not pending (yet): show nothing until the real write lands
    }
    const mine = ++seq.current
    void applyMarkdown(editor, md, () => mine !== seq.current).then(async (changed) => {
      if (changed === null) return
      streaming.current = true
      docStreaming.value = true
      last.current = await toMarkdown(editor) // counts as saved, so it is never written back
      requestAnimationFrame(() => {
        measure()
        fadeWords(editor, changed)
        if (manual.current || !changed.length) return
        body.current?.querySelector<HTMLElement>(`[data-id="${changed[changed.length - 1].id}"]`)?.scrollIntoView({ block: 'nearest' })
      })
    })
  }, [d])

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
    const md = await toMarkdown(editor)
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
  useEffect(() => {
    manual.current = false
    scroller.current?.scrollTo({ top: 0 })
  }, [id, docId])
  // Placeholders are redrawn when the editor re-renders blocks (typing, undo, paste) or the width changes.
  useEffect(() => {
    const el = body.current
    if (!el) return
    const mo = new MutationObserver(measure)
    mo.observe(el, { childList: true, subtree: true, characterData: true })
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    measure()
    return () => (mo.disconnect(), ro.disconnect())
  }, [])

  return (
    <div ref={wrap} class="relative h-full">
      {!has && (
        <div class="enter-soft absolute inset-0 z-10 flex flex-col items-center justify-center gap-1 px-8 text-center">
          <div class="text-sm font-medium">This document is gone</div>
          <div class="text-xs text-muted-foreground">Close this tab.</div>
        </div>
      )}
      {has && pending > 0 && (
        <div class="enter-soft absolute left-1/2 top-2 z-10 flex -translate-x-1/2 items-center gap-1.5 rounded-full border bg-popover/95 px-3 py-1 text-[11px] font-medium text-muted-foreground shadow-sm backdrop-blur">
          {writing && <span class="size-1.5 animate-pulse rounded-full bg-primary" />}
          {writing ? `Writing · ${pending} section${pending > 1 ? 's' : ''} left` : `${pending} section${pending > 1 ? 's' : ''} not written`}
        </div>
      )}
      <div
        ref={scroller}
        onWheel={() => (manual.current = true)}
        onTouchMove={() => (manual.current = true)}
        class={cn('scroll-y h-full transition-opacity duration-300', !has && 'pointer-events-none opacity-0')}
      >
        <div ref={body} class="relative mx-auto max-w-[680px] select-text py-6">
          <BlockNoteView editor={editor} theme={dark ? 'dark' : 'light'} className="pengy-editor" onChange={onChange} />
          {marks.map((m, i) => (
            <div
              key={i}
              class="placeholder pointer-events-none absolute flex items-center rounded-md px-3 text-[13px] text-muted-foreground"
              style={{ top: m.top, left: m.left, width: m.width, height: m.height }}
            >
              <span class="truncate">Writing: {m.intent}…</span>
            </div>
          ))}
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
