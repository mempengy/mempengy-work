import { memo } from 'preact/compat'
import { useEffect, useMemo, useRef, useState } from 'preact/hooks'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { parseFlowLink } from '../../../shared/flow'
import { parseA2UILink } from '../../../shared/a2ui'
import { parseHtmlLink } from '../../../shared/html'
import { MermaidDiagram } from './MermaidDiagram'
import { FlowLinkCard } from './FlowLinkCard'
import { A2UISurfaceView } from './A2UISurfaceView'
import { A2UILinkCard } from './A2UILinkCard'
import { HtmlLinkCard } from './HtmlLinkCard'

function useIsDark() {
  const [dark, setDark] = useState(() => document.documentElement.classList.contains('dark'))
  useEffect(() => {
    const sync = () => setDark(document.documentElement.classList.contains('dark'))
    const mo = new MutationObserver(sync)
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] })
    return () => mo.disconnect()
  }, [])
  return dark
}

const textFromChildren = (children: any): string => {
  if (typeof children === 'string') return children
  if (Array.isArray(children)) return children.map(textFromChildren).join('')
  if (children?.props?.children !== undefined) return textFromChildren(children.props.children)
  return ''
}

const remark = [remarkGfm]
const makeComponents = (dark: boolean, live: boolean) => ({
  // Links leave the app (the main process hands them to the system browser). Only the safe schemes survive urlTransform.
  a: ({ node: _n, ...p }: any) => <a {...p} target="_blank" rel="noreferrer noopener" />,
  // Wide tables scroll instead of stretching the chat.
  table: ({ node: _n, ...p }: any) => (
    <div class="md-table">
      <table {...p} />
    </div>
  ),
  // Render standalone [[flow:<id>|<title>]], [[a2ui:<id>|<title>]], [[html:<id>|<title>]] lines as interactive preview cards.
  p: ({ node: _n, children, ...p }: any) => {
    const raw = textFromChildren(children)
    const flowLink = parseFlowLink(raw)
    if (flowLink) return <FlowLinkCard flowId={flowLink.id} title={flowLink.title} />
    const a2uiLink = parseA2UILink(raw)
    if (a2uiLink) return <A2UILinkCard a2uiId={a2uiLink.id} title={a2uiLink.title} />
    const htmlLink = parseHtmlLink(raw)
    if (htmlLink) return <HtmlLinkCard htmlId={htmlLink.id} title={htmlLink.title} />
    return <p {...p}>{children}</p>
  },
  // Render fenced ```mermaid and ```a2ui blocks inline once streaming completes (avoid flashing parse errors mid-stream).
  pre: ({ node, children, ...p }: any) => {
    const codeNode = node?.children?.[0]
    const cls = codeNode?.properties?.className
    const hasLang = (lang: string) => (Array.isArray(cls) ? cls.includes(`language-${lang}`) : typeof cls === 'string' && cls.includes(`language-${lang}`))
    if (hasLang('mermaid')) {
      const code = String(codeNode?.children?.[0]?.value ?? textFromChildren(children)).replace(/\n$/, '')
      if (!live) return <MermaidDiagram code={code} dark={dark} />
      return (
        <div class="my-2 overflow-hidden rounded-lg border bg-card">
          <div class="border-b bg-muted/40 px-3 py-1.5 text-[10px] font-medium uppercase tracking-wider text-muted-foreground">Mermaid diagram · drawing…</div>
          <pre class="!m-0 !rounded-none !border-0">
            <code>{code}</code>
          </pre>
        </div>
      )
    }
    if (hasLang('a2ui')) {
      const code = String(codeNode?.children?.[0]?.value ?? textFromChildren(children)).replace(/\n$/, '')
      if (!live) return <A2UISurfaceView code={code} inline />
      return (
        <div class="my-2 overflow-hidden rounded-lg border bg-card">
          <div class="border-b bg-muted/40 px-3 py-1.5 text-[10px] font-medium uppercase tracking-wider text-muted-foreground">Visual · building…</div>
          <pre class="!m-0 !rounded-none !border-0">
            <code>{code}</code>
          </pre>
        </div>
      )
    }
    return <pre {...p}>{children}</pre>
  }
})

/** Wraps every word of prose in <span class="tok">, so words that appear later can fade in. Code is left alone. */
function fadeWords() {
  const walk = (node: any) => {
    if (!node.children || node.tagName === 'pre' || node.tagName === 'code') return
    const out: any[] = []
    for (const c of node.children) {
      if (c.type === 'text') {
        for (const part of String(c.value).split(/(\s+)/)) {
          if (!part) continue
          out.push(/^\s+$/.test(part) ? { type: 'text', value: part } : { type: 'element', tagName: 'span', properties: { className: ['tok'] }, children: [{ type: 'text', value: part }] })
        }
      } else {
        walk(c)
        out.push(c)
      }
    }
    node.children = out
  }
  return (tree: any) => walk(tree)
}
const rehypeLive = [fadeWords]

/**
 * Smooths a bursty token stream: words are released at a steady pace (faster when the backlog grows), only whole
 * words, so each one can fade in. A message that is already complete on mount is shown at once.
 */
export function useReveal(full: string, streaming: boolean) {
  const [n, setN] = useState(streaming ? 0 : full.length)
  const latest = useRef({ full, streaming })
  latest.current = { full, streaming }
  const caughtUp = n >= full.length
  useEffect(() => {
    if (caughtUp && !streaming) return
    let raf = 0
    let last = 0
    const tick = (t: number) => {
      raf = requestAnimationFrame(tick)
      if (t - last < 40) return // ~25 releases a second
      last = t
      const { full, streaming } = latest.current
      setN((cur) => {
        if (cur >= full.length) return cur
        const limit = streaming ? Math.max(cur, full.search(/\s\S*$/) + 1) : full.length // while streaming, never reveal a half-received word
        if (cur >= limit) return cur
        let words = Math.min(10, 1 + Math.floor((limit - cur) / 50)) // bigger backlog, bigger steps
        const re = /\s*\S+/y
        let i = cur
        while (words-- > 0) {
          re.lastIndex = i
          const m = re.exec(full)
          if (!m || re.lastIndex > limit) {
            i = limit
            break
          }
          i = re.lastIndex
        }
        return i
      })
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [caughtUp, streaming])
  return { shown: full.slice(0, n), live: streaming || !caughtUp }
}

/** Renders model output as Markdown. Raw HTML in the text is not rendered (react-markdown escapes it). */
export const Markdown = memo(function Markdown({ text, streaming = false }: { text: string; streaming?: boolean }) {
  const { shown, live } = useReveal(text, streaming)
  const dark = useIsDark()
  const components = useMemo(() => makeComponents(dark, live), [dark, live])
  return (
    <div class={'md select-text' + (live ? ' live' : '')}>
      <ReactMarkdown remarkPlugins={remark} rehypePlugins={live ? rehypeLive : undefined} components={components}>
        {shown}
      </ReactMarkdown>
    </div>
  )
})

/** Plain streaming text that fades in word by word at a steady pace, like the chat. Words already shown are not re-animated. */
export function FadeText({ text, streaming }: { text: string; streaming: boolean }) {
  const { shown, live } = useReveal(text, streaming)
  if (!live) return <>{shown}</>
  return (
    <>
      {shown.split(/(\s+)/).map((w, i) => (/^\s*$/.test(w) ? w : <span key={i} class="tw">{w}</span>))}
    </>
  )
}
