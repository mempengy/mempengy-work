import type { ComponentChildren } from 'preact'
import { useEffect, useRef, useState } from 'preact/hooks'
import { cn } from '@/lib/utils'

/** Height-animated disclosure using the grid 0fr→1fr trick: no JS measuring, no layout jank. */
export function Collapse({ open, children, class: cls }: { open: boolean; children: ComponentChildren; class?: string }) {
  return (
    <div
      class={cn('grid transition-[grid-template-rows,opacity] duration-300 ease-[var(--ease)]', cls)}
      style={{ gridTemplateRows: open ? '1fr' : '0fr', opacity: open ? 1 : 0 }}
      aria-hidden={!open}
    >
      <div class="min-h-0 overflow-hidden">{children}</div>
    </div>
  )
}

export function AnimatedCheck({ size = 14, class: cls }: { size?: number; class?: string }) {
  return (
    <svg class={cn('check pop', cls)} width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
      <path d="M3 8.5l3.2 3.2L13 5" />
    </svg>
  )
}

export function Dots() {
  return (
    <span class="dots inline-flex items-center align-middle" aria-hidden>
      <span />
      <span />
      <span />
    </span>
  )
}

export function Caret() {
  return <span class="caret" />
}

/** Streams text in, like tokens arriving. */
export function Typewriter({ text, cps = 140 }: { text: string; cps?: number }) {
  const [n, setN] = useState(0)
  useEffect(() => {
    setN(0)
    const start = performance.now()
    let raf = 0
    const tick = (t: number) => {
      const v = Math.min(text.length, Math.floor(((t - start) / 1000) * cps))
      setN(v)
      if (v < text.length) raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [text])
  return (
    <>
      {text.slice(0, n)}
      {n < text.length && <Caret />}
    </>
  )
}

/** Keeps a scroller pinned to the bottom while content grows, unless the user scrolled away. */
export function useStickToBottom<T extends HTMLElement>() {
  const ref = useRef<T>(null)
  useEffect(() => {
    const el = ref.current
    if (!el || !el.firstElementChild) return
    let pinned = true
    const onScroll = () => (pinned = el.scrollHeight - el.scrollTop - el.clientHeight < 72)
    el.addEventListener('scroll', onScroll, { passive: true })
    const ro = new ResizeObserver(() => {
      if (pinned) el.scrollTop = el.scrollHeight
    })
    ro.observe(el.firstElementChild)
    return () => {
      el.removeEventListener('scroll', onScroll)
      ro.disconnect()
    }
  }, [])
  return ref
}
