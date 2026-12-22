import { BlockNoteSchema, defaultBlockSpecs, defaultInlineContentSpecs } from '@blocknote/core'
import { Plugin, PluginKey } from 'prosemirror-state'
import { Decoration, DecorationSet } from 'prosemirror-view'
import { createReactBlockSpec, FormattingToolbarController, useCreateBlockNote } from '@blocknote/react'
import { BlockNoteView } from '@blocknote/shadcn'
import '@blocknote/shadcn/style.css'
import { signal } from '@preact/signals'
import { useEffect, useRef, useState } from 'preact/hooks'
import { actorColor, actorName, activeId } from '@/state'
import type { Actor } from '../../../shared/actor'
import { markSeen } from '@/docs'
import { draft, stateOf } from '@/agent'
import { PENDING, fillSection, pendingCount } from '../../../shared/outline'
import { diffBlocks } from '../../../shared/block-merge'
import { Sparkles } from 'lucide-preact'
import { MARK_MS } from './office/types'
import { flowLinkMarker, parseFlowLink } from '../../../shared/flow'
import { cn } from '@/lib/utils'
import { ArtifactMeta } from './ArtifactMeta'
import { DocFormatBar, FileToolbar } from './DocFormatBar'
import { DocOutline, type Heading } from './DocOutline'
import { DocSideMenu } from './DocSideMenu'
import { ArtifactLinkContent, ArtifactMentions } from './doc-artifact-links'
import { CHIP, chipMarker, chipsToMarkers, mapContent, markersToChips } from '../../../shared/doc-chips'
import { escapeMarkerPipes } from '../../../shared/inline-artifact-links'
import { CommentsLayer, CommentsPanel, currentDoc, loadComments } from './doc-comments'
import { MermaidDiagram } from './MermaidDiagram'
import { artifactTick, currentArtifactFlush, flushArtifact, historyOpen, outlineHidden, outlineListed, outlineOpen, outlineRail, setArtifactFlush } from './editor-state'
import { FlowLinkCard } from './FlowLinkCard'
import { A2UILinkCard } from './A2UILinkCard'
import { HtmlLinkCard } from './HtmlLinkCard'
import { a2uiLinkMarker, parseA2UILink } from '../../../shared/a2ui'
import { htmlLinkMarker, parseHtmlLink } from '../../../shared/html'
import type { Artifact, ArtifactVersion } from '../../../shared/ipc'
import { api } from '@/api'
import { useAnimatedPresence } from './ui/motion'
import { useDismiss } from './ui/use-dismiss'
import { ClaimNote } from '../huddle/components/ClaimNote'
import { ClaimGlow } from '../huddle/components/ClaimGlow'
import { ActorMark } from '../huddle/components/huddle-messages'
import { copy } from '../../../themes/active'

const editorDark = signal(false)

// Custom block: a bar chart the agent can insert (data is a JSON string prop).
const PriceChart = createReactBlockSpec(
  {
    type: 'priceChart',
    propSchema: { title: { default: copy.editor.doc.chart }, data: { default: '[]' } },
    content: 'none'
  },
  {
    render: (props) => {
      const rows: [string, number][] = JSON.parse(props.block.props.data)
      const max = Math.max(...rows.map((r) => r[1]), 1)
      return (
        <div class="my-1 w-full rounded-lg border bg-card p-4" contentEditable={false}>
          <div class="mb-3 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
            {props.block.props.title}
          </div>
          <div class="space-y-2.5">
            {rows.map(([name, v], i) => (
              <div key={name} class="flex items-center gap-3">
                <span class="w-14 text-xs text-muted-foreground">{name}</span>
                <div class="h-5 flex-1 overflow-hidden rounded-sm bg-muted">
                  <div
                    class="h-full origin-left rounded-sm bg-primary/80"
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
  blockSpecs: { ...defaultBlockSpecs, priceChart: PriceChart(), mermaid: MermaidBlock(), flowLink: FlowLinkBlock(), a2uiLink: A2UILinkBlock(), htmlLink: HtmlLinkBlock() },
  inlineContentSpecs: { ...defaultInlineContentSpecs, [CHIP]: ArtifactLinkContent }
})

const sig = (b: any): string => JSON.stringify([b.type, b.props, b.content, (b.children ?? []).map(sig)])

/** A block that just changed, and how much of its text was already there (that part is not faded again). */
interface Changed {
  id: string
  from: number
  plain: boolean // flowing text we can fade word by word; tables, code and the like are not
}

const textOf = (b: any): string | null => (Array.isArray(b?.content) ? b.content.map((c: any) => (typeof c.text === 'string' ? c.text : c.type === CHIP ? chipMarker(c) : c.content ? textOf({ content: c.content }) : '')).join('') : null)

/** Convert markdown-parsed blocks so ```mermaid, [[flow:...]], [[a2ui:...]], and [[html:...]] render as custom blocks. */
function blocksIn(blocks: any[]): any[] {
  return blocks.map((b) => {
    const children = Array.isArray(b.children) && b.children.length ? blocksIn(b.children) : b.children
    if (b.type === 'codeBlock') {
      const lang = String(b.props?.language ?? '').toLowerCase()
      if (lang === 'mermaid') return { type: 'mermaid', props: { code: textOf(b) ?? '' }, children }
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
    const content = b.type === 'codeBlock' ? b.content : mapContent(b.content, markersToChips)
    return { ...b, content, children }
  })
}

/** Convert custom blocks back to standard blocks so blocksToMarkdownLossy preserves them losslessly. */
function blocksOut(blocks: any[]): any[] {
  return blocks.map((b) => {
    const children = Array.isArray(b.children) && b.children.length ? blocksOut(b.children) : b.children
    if (b.type === 'mermaid') {
      return { type: 'codeBlock', props: { language: 'mermaid' }, content: [{ type: 'text', text: String(b.props?.code ?? ''), styles: {} }], children }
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
    return { ...b, content: mapContent(b.content, chipsToMarkers), children }
  })
}

const readMarkdown = async (editor: { tryParseMarkdownToBlocks(md: string): unknown }, md: string) => blocksIn((await editor.tryParseMarkdownToBlocks(escapeMarkerPipes(md))) as Parameters<typeof blocksIn>[0])

const toMarkdown = (editor: any): Promise<string> => editor.blocksToMarkdownLossy(blocksOut(editor.document))

const emptyLine = (b: { type: string; children?: unknown[] }) => b.type === 'paragraph' && !textOf(b) && !b.children?.length

/**
 * Bring the editor to new markdown by replacing only the blocks that changed, so the cursor, selection and
 * scroll stay where they are while the agent writes. Returns the blocks that changed, or null when `stale` says
 * the editor moved on while the markdown was being read (a newer version arrived, or the user typed).
 */
async function applyMarkdown(editor: any, md: string, stale: () => Promise<boolean>): Promise<Changed[] | null> {
  const next = await readMarkdown(editor, md)
  if (await stale()) return null
  const cur: any[] = editor.document
  // Markdown has no empty lines to keep, so the ones in the editor (where the user is about to type) are left alone.
  const hunks = diffBlocks(cur, next, (x, y) => sig(x) === sig(y)).filter((h) => h.insert.length || !cur.slice(h.from, h.to).every(emptyLine))
  const changed: Changed[] = []
  // Last first, so the positions of the earlier runs still hold.
  for (const h of hunks.reverse()) {
    const old = cur.slice(h.from, h.to)
    let added: { id: string }[] = []
    if (old.length && h.insert.length) added = editor.replaceBlocks(old, h.insert).insertedBlocks
    else if (h.insert.length) added = editor.insertBlocks(h.insert, cur[h.from - 1] ?? cur[0], h.from ? 'after' : 'before')
    else editor.removeBlocks(old)
    changed.unshift(...added.map((blk, i): Changed => {
      const now = textOf(h.insert[i])
      const was = textOf(old[i])
      return { id: blk.id, plain: now !== null, from: now !== null && was && now.startsWith(was) && h.insert[i].type === old[i].type ? was.length : 0 }
    }))
  }
  return changed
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

/** Where a block the agent changed is, and whether it starts a run of them (which carries the name). */
interface Spot { id: string; top: number; left: number; width: number; height: number; first: boolean }

function findSpots(root: HTMLElement | null, ids: Iterable<string>): Spot[] {
  if (!root) return []
  const base = root.getBoundingClientRect()
  const out: Spot[] = []
  for (const id of ids) {
    const el = root.querySelector<HTMLElement>(`[data-id="${id}"]`)
    if (!el) continue
    const r = el.getBoundingClientRect()
    out.push({ id, top: Math.round(r.top - base.top), left: Math.round(r.left - base.left), width: Math.round(r.width), height: Math.round(r.height), first: true })
  }
  out.sort((a, b) => a.top - b.top)
  return out.map((s, i) => ({ ...s, first: i === 0 || s.top - (out[i - 1].top + out[i - 1].height) > 8 }))
}

/** What the editor and the store last agreed on, for the document on screen. */
interface Synced {
  /** The editor's markdown then. Empty before the first load. The user's changes are what differs from it. */
  text: string
  /** The store's markdown then, which keeps its own spelling. */
  stored: string
  version: number
  /** Saves run one after another, each building on the one before. */
  saving: Promise<void>
}

const synced = (): Synced => ({ text: '', stored: '', version: 0, saving: Promise.resolve() })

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
    out.push({ top: Math.round(r.top - base.top), left: Math.round(r.left - base.left), width: Math.round(el.closest('.bn-block-content')?.getBoundingClientRect().width ?? r.width), height: Math.max(28, Math.round(r.height)), intent: m[1] || copy.editor.doc.toBeWritten })
  }
  return out
}

const ago = (t: number) => new Date(t).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })

/** The pane width from which the list of headings stays beside the text. */
const RAIL_FROM = 900

/** The headings on screen, without the document's title. */
function findHeadings(root: HTMLElement | null): Heading[] {
  const all = [...(root?.querySelectorAll<HTMLElement>(".bn-block-content[data-content-type='heading']") ?? [])]
  const first = root?.querySelector('.bn-block-content')
  return all.flatMap((el) => {
    const level = Number(el.dataset.level ?? 1)
    const id = el.closest<HTMLElement>('[data-id]')?.dataset.id
    const text = el.textContent?.trim()
    return id && text && !(el === first && level === 1) ? [{ id, level, text }] : []
  })
}

/** Where the line about the author goes: under the title, or null when the document does not start with one. */
function findByline(root: HTMLElement | null): { top: number; left: number; width: number } | null {
  const title = root?.querySelector<HTMLElement>(".bn-editor > .bn-block-group > .bn-block-outer:first-child > .bn-block > .bn-block-content[data-content-type='heading']:not([data-level='2']):not([data-level='3'])")
  const text = title?.querySelector<HTMLElement>('.bn-inline-content')
  if (!root || !title || !text) return null
  const base = root.getBoundingClientRect()
  const box = title.getBoundingClientRect()
  const r = text.getBoundingClientRect()
  return { top: Math.round(box.bottom - base.top) + 2, left: Math.round(r.left - base.left), width: Math.round(r.width) }
}

/** Shows one document, the one in the active tab. Switching tabs swaps the content; unsaved typing is saved first. */
export function ArtifactEditor({ dark, docId }: { dark: boolean; docId: number }) {
  editorDark.value = dark
  const editor = useCreateBlockNote({ schema })
  const id = activeId.value
  const tick = artifactTick.value
  const [has, setHas] = useState(false)
  const [versions, setVersions] = useState<ArtifactVersion[] | null>(null) // null while they load
  // Who made the text just loaded: its edits and the 'edited above/below' note are signed by that actor.
  const [who, setWho] = useState<Actor>('persona')
  const sync = useRef<Synced>(synced())
  const shownFor = useRef('')
  const timer = useRef<number | undefined>(undefined)
  const scroller = useRef<HTMLDivElement>(null)
  const wrap = useRef<HTMLDivElement>(null)
  const body = useRef<HTMLDivElement>(null)
  const streaming = useRef(false) // a draft section has been laid over the document since the last real load
  const seq = useRef(0) // orders concurrent loads so an older one never lands after a newer one
  const manual = useRef(false) // the user scrolled by hand, so stop following the agent
  const [pending, setPending] = useState(0)
  const [marks, setMarks] = useState<Mark[]>([])
  const marksEqual = (a: Mark[], b: Mark[]) =>
    a.length === b.length && a.every((m, i) => m.top === b[i].top && m.left === b[i].left && m.width === b[i].width && m.height === b[i].height && m.intent === b[i].intent)
  const fresh = useRef(new Map<string, number>()) // blocks the agent changed -> when their mark ends
  const [spots, setSpots] = useState<Spot[]>([])
  const [away, setAway] = useState<{ id: string; below: boolean } | null>(null) // a marked change that is off screen
  const [byline, setByline] = useState<{ top: number; left: number; width: number } | null>(null)
  const [headings, setHeadings] = useState<Heading[]>([])
  const [current, setCurrent] = useState<string | null>(null) // the heading being read
  const [rail, setRail] = useState(false)
  /** The last heading that has reached the top part of the view. */
  const picked = useRef(false) // a heading was chosen from the list: it stays marked until the user scrolls
  const follow = (list: Heading[]) => {
    if (picked.current) return
    const line = (scroller.current?.getBoundingClientRect().top ?? 0) + 96
    let at = list[0]?.id ?? null
    for (const h of list) {
      const el = body.current?.querySelector<HTMLElement>(`[data-id="${h.id}"]`)
      if (el && el.getBoundingClientRect().top <= line) at = h.id
    }
    setCurrent(at)
  }
  const goTo = (block: string) => {
    manual.current = true
    picked.current = true // near the end it cannot reach the top, so the scroll position would mark another
    setCurrent(block)
    outlineOpen.value = false
    body.current?.querySelector<HTMLElement>(`[data-id="${block}"]`)?.scrollIntoView({ block: 'start', behavior: 'smooth' })
  }
  const measure = () => {
    const found = findHeadings(body.current)
    setHeadings((cur) => (JSON.stringify(cur) === JSON.stringify(found) ? cur : found))
    follow(found)
    setRail((wrap.current?.clientWidth ?? 0) >= RAIL_FROM)
    const under = findByline(body.current)
    setByline((cur) => (cur?.top === under?.top && cur?.left === under?.left && cur?.width === under?.width ? cur : under))
    const next = findMarks(body.current)
    setMarks((cur) => (marksEqual(cur, next) ? cur : next))
    const at = findSpots(body.current, fresh.current.keys())
    setSpots((cur) => (JSON.stringify(cur) === JSON.stringify(at) ? cur : at))
    const view = scroller.current?.getBoundingClientRect()
    const top = body.current?.getBoundingClientRect().top ?? 0
    const seen = !view || at.some((s) => top + s.top + s.height > view.top && top + s.top < view.bottom)
    const hidden = seen || !at.length ? null : { id: at[0].id, below: top + at[0].top >= view.bottom }
    setAway((cur) => (cur?.id === hidden?.id && cur?.below === hidden?.below ? cur : hidden))
  }
  const highlight = (changed: Changed[]) => {
    for (const c of changed) fresh.current.set(c.id, Date.now() + MARK_MS)
    setTimeout(() => {
      for (const [block, until] of fresh.current) if (until <= Date.now()) fresh.current.delete(block)
      measure()
    }, MARK_MS + 50)
  }
  const writing = stateOf(id ?? '').status === 'running'

  /** The user has typed something the store does not have. */
  const typed = async (s: Synced) => s.text !== '' && (await toMarkdown(editor)) !== s.text

  const show = async (a: Artifact | null) => {
    currentDoc.value = a?.id ?? null
    if (a) setWho(a.actor)
    setHas(!!a)
    const s = sync.current
    if (!a) {
      Object.assign(s, { text: '', stored: '', version: 0 })
      editor.replaceBlocks(editor.document, [{ type: 'paragraph' }])
      return
    }
    if (a.markdown === s.stored && a.version === s.version && !streaming.current) return
    const first = !s.text
    // Only a new version is the agent's writing; a rename or a reload is not marked.
    const wrote = !first && a.version > s.version
    const mine = ++seq.current
    // Never laid over unsaved typing: the save that is due merges the two, then shows the result.
    const changed = await applyMarkdown(editor, a.markdown, async () => mine !== seq.current || (await typed(s)))
    if (changed === null) return
    const streamed = streaming.current
    streaming.current = false
    setPending(pendingCount(a.markdown))
    s.stored = a.markdown
    s.version = a.version
    // What the editor now holds counts as saved, so applying the agent's text never saves back over a newer write.
    s.text = await toMarkdown(editor)
    requestAnimationFrame(() => {
      if (wrote) highlight(changed)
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
      // Follow the writing unless the user has scrolled or typed on their own.
      if (!manual.current && !streamed) els[0]?.scrollIntoView({ block: 'center', behavior: 'smooth' })
    })
  }

  // A section the agent is still writing: lay its text so far over the stored document. The store's text stays as it is until the
  // finished write replaces it.
  const d = draft.value
  useEffect(() => {
    if (!d) return
    const s = sync.current
    if (d.threadId !== id || (d.artifactId && d.artifactId !== docId) || !s.stored) return
    // Only whole words are shown, as in the chat; the last, possibly half-typed word waits for the next update.
    const text = d.markdown.replace(/\S+$/, '')
    if (!text.trim()) return
    let md: string
    try {
      md = fillSection(s.stored, d.heading, text)
    } catch {
      return // the heading is not pending (yet): show nothing until the real write lands
    }
    const mine = ++seq.current
    void applyMarkdown(editor, md, async () => mine !== seq.current || (await typed(s))).then(async (changed) => {
      if (changed === null) return
      streaming.current = true
      s.text = await toMarkdown(editor) // counts as saved, so it is never written back
      requestAnimationFrame(() => {
        highlight(changed)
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
      sync.current = synced()
      streaming.current = false
      fresh.current.clear()
    }
    void api.artifacts.get(id, docId).then((a) => { if (!dead) void show(a) })
    return () => void (dead = true)
  }, [id, docId, tick])

  useEffect(() => void loadComments(id, docId), [id, docId, tick])

  useEffect(() => {
    if (historyOpen.value && id) void api.artifacts.versions(id, docId).then(setVersions)
  }, [historyOpen.value, id, docId, tick])

  const save = () => {
    clearTimeout(timer.current)
    timer.current = undefined
    const s = sync.current
    if (!id || !has) return s.saving
    const text = toMarkdown(editor) // read now: by the time it is this save's turn the editor may show another document
    s.saving = s.saving.then(async () => {
      const md = await text
      const from = s.text
      if (md === from) return
      s.text = md
      const a = await api.artifacts.save(id, docId, md, from).catch((e) => {
        s.text = from // try again with the next save
        throw e
      })
      markSeen(await api.artifacts.list(id)) // the title may have followed the first heading
      if (!a) return
      // The agent wrote while the user was typing: bring its changes, now merged with the user's, into the editor.
      if (a.version === s.version) s.stored = a.markdown
      else if (sync.current === s) await show(a)
    }).catch((e) => console.error('Could not save the document', e))
    return s.saving
  }
  const onChange = () => {
    clearTimeout(timer.current)
    timer.current = window.setTimeout(() => void save(), 600)
  }
  // Typing not yet saved is written before the agent can read or change the document, and when leaving the document or task.
  useEffect(() => {
    setArtifactFlush(async () => {
      await (timer.current !== undefined ? save() : sync.current.saving)
    })
    return () => {
      const f = currentArtifactFlush()
      setArtifactFlush(null)
      void f?.()
    }
  }, [id, docId, has])
  useEffect(() => {
    manual.current = false
    scroller.current?.scrollTo({ top: 0 })
    setSpots([])
    setAway(null)
  }, [id, docId])
  // Placeholders are redrawn when the editor re-renders blocks (typing, undo, paste) or the width changes.
  useEffect(() => {
    const el = body.current
    if (!el) return
    let raf = 0
    const schedule = () => {
      if (raf) return
      raf = requestAnimationFrame(() => {
        raf = 0
        measure()
      })
    }
    const mo = new MutationObserver(schedule)
    mo.observe(el, { childList: true, subtree: true, characterData: true })
    const ro = new ResizeObserver(schedule)
    ro.observe(el)
    measure()
    return () => {
      mo.disconnect()
      ro.disconnect()
      if (raf) cancelAnimationFrame(raf)
    }
  }, [])

  const listed = has && headings.length > 1
  const railShown = listed && rail && !outlineHidden.value
  useEffect(() => {
    outlineListed.value = listed
    outlineRail.value = rail
    if (!listed || rail) outlineOpen.value = false
    return () => void (outlineListed.value = false)
  }, [listed, rail])
  // What was open over one document does not follow to the next.
  useEffect(() => {
    picked.current = false
    outlineOpen.value = false
    historyOpen.value = false
    setVersions(null)
  }, [id, docId])
  useDismiss(outlineOpen.value, 'outline', () => (outlineOpen.value = false))
  useDismiss(historyOpen.value, 'history', () => (historyOpen.value = false))

  const historyPresence = useAnimatedPresence(historyOpen.value)
  const outlinePresence = useAnimatedPresence(outlineOpen.value)
  return (
    <div ref={wrap} class="relative h-full">
      {!has && (
        <div class="enter-soft absolute inset-0 z-10 flex flex-col items-center justify-center gap-1 px-8 text-center">
          <div class="text-sm font-medium">{copy.editor.doc.deleted}</div>
          <div class="text-xs text-muted-foreground">{copy.common.closeTab}</div>
        </div>
      )}
      {has && pending > 0 && (
        <div class="enter-soft absolute left-1/2 top-2 z-10 flex -translate-x-1/2 items-center gap-1.5 rounded-full border bg-popover/95 px-3 py-1 text-[11px] font-medium text-muted-foreground shadow-popover backdrop-blur">
          {writing && <span class="size-1.5 animate-pulse rounded-full bg-primary" />}
          {writing ? copy.editor.doc.writingLeft(pending) : copy.editor.doc.notWritten(pending)}
        </div>
      )}
      <div
        ref={scroller}
        onWheel={() => ((manual.current = true), (picked.current = false))}
        onTouchMove={() => ((manual.current = true), (picked.current = false))}
        onKeyDown={() => ((manual.current = true), (picked.current = false))}
        onPointerDown={() => (picked.current = false)}
        onScroll={() => (fresh.current.size ? measure() : follow(headings))}
        class={cn('scroll-y @container h-full transition-opacity duration-300', !has && 'pointer-events-none opacity-0', railShown && 'pl-52')}
      >
        {has && <div class="mx-auto flex max-w-[660px] justify-end"><ClaimNote artifactId={docId} /></div>}
        <div ref={body} class="relative mx-auto max-w-[660px] select-text py-8">
          {has && <ClaimGlow artifactId={docId} body={body} />}
          {has && !byline && <div class="mb-2 flex px-[clamp(28px,6cqw,52px)]"><ArtifactMeta docId={docId} /></div>}
          {has && byline && (
            <div class="absolute z-[1] flex select-none" style={{ top: byline.top, left: byline.left, width: byline.width }}>
              <ArtifactMeta docId={docId} />
            </div>
          )}
          <BlockNoteView editor={editor} theme={dark ? 'dark' : 'light'} className="pengy-editor" onChange={onChange} formattingToolbar={false} sideMenu={false}>
            <DocSideMenu />
            <ArtifactMentions current={docId} />
            <FormattingToolbarController formattingToolbar={FileToolbar} />
          </BlockNoteView>
          {marks.map((m, i) => (
            <div
              key={i}
              class="placeholder pointer-events-none absolute flex items-center rounded-md px-3 text-[13px] text-muted-foreground"
              style={{ top: m.top, left: m.left, width: m.width, height: m.height }}
            >
              <span class="truncate">{copy.editor.doc.writing(m.intent)}</span>
            </div>
          ))}
          {spots.map((s) => (
            <div key={s.id} class="enter-soft pointer-events-none absolute rounded-r-sm border-l-2" style={{ top: s.top, left: s.left - 8, width: s.width + 8, height: s.height, borderColor: actorColor(who), background: `${actorColor(who)}12` }}>
              {s.first && (
                <span class="absolute right-0 top-0 flex -translate-y-1/2 items-center gap-0.5 rounded-sm px-1.5 text-[10px] font-medium leading-4 text-on-color" style={{ background: actorColor(who) }}>
                  {who === 'persona' && <Sparkles size={9} aria-hidden />}
                  <ActorMark actor={who} size={14} />
                  {actorName(who)}
                </span>
              )}
            </div>
          ))}
        </div>
      </div>
      {has && away && (
        <button
          class="enter-soft absolute left-1/2 z-10 flex -translate-x-1/2 items-center gap-1 rounded-full px-3 py-1 text-[11px] font-medium text-on-color shadow-popover"
          style={{ background: actorColor(who), ...(away.below ? { bottom: 8 } : { top: 36 }) }}
          onClick={() => body.current?.querySelector<HTMLElement>(`[data-id="${away.id}"]`)?.scrollIntoView({ block: 'center', behavior: 'smooth' })}
        >
          {who === 'persona' && <Sparkles size={11} aria-hidden />}
          <ActorMark actor={who} size={16} />{copy.editor.doc.edited(actorName(who), away.below ? copy.editor.doc.below : copy.editor.doc.above)}</button>
      )}
      {has && <CommentsLayer id={id} doc={docId} root={body} wrap={wrap} format={(hold, room) => <DocFormatBar editor={editor} hold={hold} room={room} />} />}
      {railShown && (
        <div class="enter-soft scroll-y absolute bottom-0 left-0 top-0 w-52 px-3 py-8">
          <div class="px-2 pb-1 text-xs font-medium text-muted-foreground">{copy.editor.doc.contents}</div>
          <DocOutline headings={headings} current={current} onPick={goTo} />
        </div>
      )}
      {outlinePresence.mounted && !rail && (
        <div
          data-popover="outline"
          data-state={outlinePresence.state}
          data-side="bottom"
          onAnimationEnd={outlinePresence.onAnimationEnd}
          class="popover-motion absolute right-3 top-2 z-20 max-h-[70%] w-64 origin-top-right overflow-auto rounded-lg border bg-popover p-1 shadow-popover"
        >
          <DocOutline headings={headings} current={current} onPick={goTo} />
        </div>
      )}
      {has && <CommentsPanel id={id} doc={docId} root={body} />}
      {historyPresence.mounted && (
        <div
          data-popover="history"
          data-state={historyPresence.state}
          data-side="bottom"
          onAnimationEnd={historyPresence.onAnimationEnd}
          class="popover-motion absolute right-3 top-2 z-20 w-64 origin-top-right rounded-lg border bg-popover p-1 shadow-popover"
        >
          <div class="px-2 py-1.5 text-xs font-medium text-muted-foreground">{copy.common.history.earlier}</div>
          {versions?.length === 0 && <div class="px-2 py-2 text-xs text-muted-foreground">{copy.common.history.none}</div>}
          <div class="max-h-64 overflow-auto">
            {versions?.map((v) => (
              <button
                key={v.id}
                class="flex w-full items-center justify-between rounded-md px-2 py-1.5 text-left text-xs transition-colors hover:bg-accent"
                onClick={async () => {
                  if (!id) return
                  await flushArtifact() // so it is in the history too
                  const a = await api.artifacts.restore(id, docId, v.id)
                  historyOpen.value = false
                  sync.current.text = ''
                  await show(a)
                }}
              >
                <span>{copy.common.versionN(v.version)}</span>
                <span class="flex items-center gap-1 text-muted-foreground"><ActorMark actor={v.actor} size={14} />{actorName(v.actor)} · {ago(v.at)}</span>
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}
