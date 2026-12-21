import { ArrowUp } from 'lucide-preact'
import { useEffect, useRef, useState } from 'preact/hooks'
import { DEFAULT_PERSONA } from '../../../../shared/ipc'
import { queueMessageTo, sendThreadMessage, stateOf } from '@/agent'
import { api } from '@/api'
import { areaMessage, boxBetween, cropOf, isSelection, popupAt, type Box, type Point, type Size } from '@/lib/area'
import { ipcErrorMessage } from '@/lib/errors'
import { notice, settings } from '@/state'
import { Button } from '../ui/button'

/** A screenshot of the page, taken when selecting began. */
export interface Shot {
  image: HTMLImageElement
  url: string
}

const POPUP: Size = { width: 288, height: 112 }

async function cropPng(image: HTMLImageElement, box: Box, slot: Size): Promise<Uint8Array> {
  const { source, out } = cropOf(box, slot, { width: image.naturalWidth, height: image.naturalHeight })
  const canvas = document.createElement('canvas')
  canvas.width = out.width
  canvas.height = out.height
  canvas.getContext('2d')!.drawImage(image, source.x, source.y, source.width, source.height, 0, 0, out.width, out.height)
  const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/png'))
  if (!blob) throw new Error('Could not cut out that area.')
  return new Uint8Array(await blob.arrayBuffer())
}

/** Send the crop and the question to the chat, or line them up if the agent is busy. */
async function ask(threadId: string, bytes: Uint8Array, text: string) {
  const att = await api.attachments.add('browser-area.png', 'image/png', bytes)
  try {
    const status = stateOf(threadId).status
    if (status === 'running' || status === 'approval') {
      if (!(await queueMessageTo(threadId, text, [att]))) throw new Error('The queue is full (10 messages).')
    } else await sendThreadMessage(threadId, text, [att])
  } catch (e) {
    void api.attachments.remove(att.id)
    throw e
  }
}

/**
 * Lies over the browser slot while the user picks an area. The native page view paints above HTML, so it is hidden meanwhile
 * and this draws on a picture of the page. Nothing is added to the page itself, so the site cannot read or fake the prompt.
 */
export function AreaAsk({ shot, threadId, tabId, onClose }: { shot: Shot; threadId: string; tabId: string; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null)
  const start = useRef<Point | null>(null)
  const [box, setBox] = useState<Box | null>(null)
  const [drawing, setDrawing] = useState(false)
  const [question, setQuestion] = useState('')
  const [sending, setSending] = useState(false)
  const input = useRef<HTMLTextAreaElement>(null)
  // The textbox takes the keys as soon as the popup appears.
  useEffect(() => {
    if (box && !drawing) input.current?.focus()
  }, [box, drawing])
  const persona = settings.value?.profile.personaName ?? DEFAULT_PERSONA
  const slot = () => ({ width: ref.current!.clientWidth, height: ref.current!.clientHeight })
  const at = (e: PointerEvent) => {
    const r = ref.current!.getBoundingClientRect()
    return { x: e.clientX - r.left, y: e.clientY - r.top }
  }

  // Escape leaves the mode. Caught first, so it does not also stop the agent's run.
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopPropagation()
      onClose()
    }
    addEventListener('keydown', key, true)
    return () => removeEventListener('keydown', key, true)
  }, [onClose])

  // The picture and the box no longer line up once the slot changes size.
  useEffect(() => {
    const el = ref.current!
    const first = { width: el.clientWidth, height: el.clientHeight }
    const watch = new ResizeObserver(() => (el.clientWidth !== first.width || el.clientHeight !== first.height) && onClose())
    watch.observe(el)
    return () => watch.disconnect()
  }, [onClose])

  const submit = async () => {
    if (!box || !question.trim() || sending) return
    setSending(true)
    try {
      const bytes = await cropPng(shot.image, box, slot())
      await ask(threadId, bytes, areaMessage(question, shot.url, tabId))
      onClose()
    } catch (e) {
      notice.value = ipcErrorMessage(e)
      setSending(false)
    }
  }

  const popup = box && !drawing && ref.current ? popupAt(box, POPUP, slot()) : null
  return (
    <div
      ref={ref}
      class="absolute inset-0 z-20 cursor-crosshair touch-none select-none overflow-hidden"
      onPointerDown={(e) => {
        if (e.button !== 0 || sending) return
        e.preventDefault()
        ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
        start.current = at(e)
        setDrawing(true)
        setBox(null)
      }}
      onPointerMove={(e) => start.current && setBox(boxBetween(start.current, at(e), slot()))}
      onPointerUp={(e) => {
        if (!start.current) return
        const next = boxBetween(start.current, at(e), slot())
        start.current = null
        setDrawing(false)
        setBox(isSelection(next) ? next : null)
      }}
    >
      <img src={shot.image.src} alt="" draggable={false} class="pointer-events-none absolute inset-0 size-full" />
      {box ? (
        // The huge shadow dims everything around the box.
        <div class="pointer-events-none absolute border-2 border-primary shadow-[0_0_0_9999px_rgba(0,0,0,0.4)]" style={{ left: box.x, top: box.y, width: box.width, height: box.height }} />
      ) : (
        <div class="pointer-events-none absolute inset-0 bg-black/20">
          <div class="mx-auto mt-3 w-fit rounded-full bg-foreground px-3 py-1 text-xs text-background shadow-md">Drag to select an area. Esc to cancel.</div>
        </div>
      )}
      {popup && (
        <div
          class="absolute flex cursor-auto flex-col gap-1.5 rounded-lg border bg-card p-2 shadow-lg"
          style={{ left: popup.x, top: popup.y, width: POPUP.width }}
          onPointerDown={(e) => e.stopPropagation()}
        >
          <textarea
            ref={input}
            rows={3}
            value={question}
            placeholder={`Ask ${persona}`}
            aria-label={`Ask ${persona}`}
            class="w-full resize-none bg-transparent px-1 text-[13px] outline-none"
            onInput={(e) => setQuestion((e.target as HTMLTextAreaElement).value)}
            onKeyDown={(e) => {
              if (e.key !== 'Enter' || e.shiftKey || e.isComposing) return
              e.preventDefault()
              void submit()
            }}
          />
          <div class="flex justify-end">
            <Button size="icon" aria-label="Send" title="Send" disabled={!question.trim() || sending} onClick={() => void submit()}>
              <ArrowUp size={14} />
            </Button>
          </div>
        </div>
      )}
    </div>
  )
}
