import { useEffect, useRef, useState } from 'preact/hooks'
import { FRAME_HEIGHT, clampHeight, shownUrl, type Shown } from '../../../../shared/shown'

/** A picture or a pre-built page the agent put in its reply. The header is ours: a page cannot draw over it or pass for the app. */
export function ShownBlock({ shown }: { shown: Shown }) {
  if (shown.kind === 'image')
    return (
      <figure class="m-0">
        <img src={shownUrl(shown)} alt={shown.title} loading="lazy" class="max-h-[480px] max-w-full rounded-lg border" />
        {shown.caption && <figcaption class="mt-1 text-xs text-muted-foreground">{shown.caption}</figcaption>}
      </figure>
    )
  return <ShownFrame shown={shown} />
}

function ShownFrame({ shown }: { shown: Shown }) {
  const frame = useRef<HTMLIFrameElement>(null)
  const [fitted, setFitted] = useState(FRAME_HEIGHT.start)

  useEffect(() => {
    if (shown.height) return
    const onMessage = (e: MessageEvent) => {
      // The one thing a page may say: how tall it is.
      const h = (e.data as { pengyHeight?: unknown } | null)?.pengyHeight
      if (e.source === frame.current?.contentWindow && typeof h === 'number' && Number.isFinite(h)) setFitted(clampHeight(h))
    }
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [shown.height])

  return (
    <div class="overflow-hidden rounded-lg border bg-card">
      <div class="flex items-center justify-between gap-2 border-b px-3 py-1.5 text-xs">
        <span class="truncate font-medium">{shown.title}</span>
        <span class="shrink-0 text-muted-foreground">Made by the agent · offline</span>
      </div>
      <iframe ref={frame} title={shown.title} src={shownUrl(shown)} sandbox="allow-scripts" referrerPolicy="no-referrer" loading="lazy" style={{ height: `${shown.height ?? fitted}px` }} class="block w-full border-0 bg-white" />
    </div>
  )
}
