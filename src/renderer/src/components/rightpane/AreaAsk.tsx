import { ArrowUp } from 'lucide-preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { DEFAULT_PERSONA } from '../../../../shared/ipc';
import { queueMessageTo, sendThreadMessage, stateOf } from '@/agent';
import { api } from '@/api';
import { areaMessage, boxBetween, cropOf, isSelection, popupAt, type Box, type Point, type Size } from '@/lib/area';
import { ipcErrorMessage } from '@/lib/errors';
import { cn } from '@/lib/utils';
import { notice, settings } from '@/state';
import { Button } from '../ui/button';
import { useAnimatedPresence } from '../ui/motion';
import { copy } from '../../../../themes/active';

/** A screenshot of the page, taken when selecting began. */
export interface Shot {
  /** Tells one selection from the next. */
  id: number;
  image: HTMLImageElement;
  url: string;
}

const POPUP: Size = { width: 288, height: 160 };

async function cropPng(image: HTMLImageElement, box: Box, slot: Size): Promise<Uint8Array> {
  const { source, out } = cropOf(box, slot, { width: image.naturalWidth, height: image.naturalHeight });
  const canvas = document.createElement('canvas');
  canvas.width = out.width;
  canvas.height = out.height;
  canvas.getContext('2d')!.drawImage(image, source.x, source.y, source.width, source.height, 0, 0, out.width, out.height);
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
  if (!blob) {
    throw new Error(copy.pane.area.failed);
  }

  return new Uint8Array(await blob.arrayBuffer());
}

/** Send the crop and the question to the chat, or line them up if the agent is busy. */
async function ask(threadId: string, bytes: Uint8Array, text: string) {
  const att = await api.attachments.add('browser-area.png', 'image/png', bytes);
  try {
    const status = stateOf(threadId).status;
    if (status === 'running' || status === 'approval') {
      if (!(await queueMessageTo(threadId, text, [att]))) {
        throw new Error(copy.chat.errors.queueFull);
      }
    } else {
      await sendThreadMessage(threadId, text, [att]);
    }
  } catch (e) {
    void api.attachments.remove(att.id);
    throw e;
  }
}

/**
 * Lies over the browser slot while the user picks an area. The native page view paints above HTML, so it is hidden meanwhile
 * and this draws on a picture of the page. Nothing is added to the page itself, so the site cannot read or fake the prompt.
 */
export function AreaAsk({
  shot,
  threadId,
  tabId,
  presence,
  onClose
}: {
  shot: Shot;
  threadId: string;
  tabId: string;
  presence: ReturnType<typeof useAnimatedPresence>;
  onClose: () => void;
}) {
  const open = presence.state === 'open';
  const ref = useRef<HTMLDivElement>(null);
  const start = useRef<Point | null>(null);
  const [box, setBox] = useState<Box | null>(null);
  const [drawing, setDrawing] = useState(false);
  const hadBox = useRef(false);
  if (box) {
    hadBox.current = true;
  }

  const [question, setQuestion] = useState('');
  const [sending, setSending] = useState(false);
  const input = useRef<HTMLTextAreaElement>(null);
  // The textbox takes the keys as soon as the popup appears.
  useEffect(() => {
    if (box && !drawing) {
      input.current?.focus();
    }
  }, [box, drawing]);
  const persona = settings.value?.profile.personaName ?? DEFAULT_PERSONA;
  const slot = () => ({ width: ref.current!.clientWidth, height: ref.current!.clientHeight });
  const at = (e: PointerEvent) => {
    const rect = ref.current!.getBoundingClientRect();

    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  };

  // Escape leaves the mode. Caught first, so it does not also stop the agent's run.
  useEffect(() => {
    if (!open) {
      return;
    }

    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') {
        return;
      }

      e.preventDefault();
      e.stopPropagation();
      onClose();
    };

    addEventListener('keydown', key, true);

    return () => removeEventListener('keydown', key, true);
  }, [open, onClose]);

  // The picture and the box no longer line up once the slot changes size.
  useEffect(() => {
    const el = ref.current!;
    const first = { width: el.clientWidth, height: el.clientHeight };
    const watch = new ResizeObserver(() => (el.clientWidth !== first.width || el.clientHeight !== first.height) && onClose());
    watch.observe(el);

    return () => watch.disconnect();
  }, [onClose]);

  const submit = async () => {
    if (!box || !question.trim() || sending) {
      return;
    }

    setSending(true);
    try {
      const bytes = await cropPng(shot.image, box, slot());
      await ask(threadId, bytes, areaMessage(question, shot.url, tabId));
      onClose();
    } catch (e) {
      notice.value = ipcErrorMessage(e);
      setSending(false);
    }
  };

  const popup = box && !drawing && ref.current ? popupAt(box, POPUP, slot()) : null;
  const card = useAnimatedPresence(open && !!popup);
  // Where the popup last was, so it can animate out from there.
  const last = useRef({ x: 0, y: 0, side: 'bottom' });
  if (popup) {
    last.current = { ...popup, side: popup.y < box!.y ? 'top' : 'bottom' };
  }

  return (
    <div
      ref={ref}
      class={cn('absolute inset-0 z-20 cursor-crosshair touch-none select-none overflow-hidden', !open && 'pointer-events-none')}
      onPointerDown={(e) => {
        if (e.button !== 0 || sending) {
          return;
        }

        e.preventDefault();
        (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
        start.current = at(e);
        setDrawing(true);
      }}
      onPointerMove={(e) => start.current && setBox(boxBetween(start.current, at(e), slot()))}
      onPointerUp={(e) => {
        if (!start.current) {
          return;
        }

        const next = boxBetween(start.current, at(e), slot());
        start.current = null;
        setDrawing(false);
        setBox(isSelection(next) ? next : null);
      }}
    >
      <img src={shot.image.src} alt="" draggable={false} class="pointer-events-none absolute inset-0 size-full" />
      {/* Only the shading, hint and popup move. The picture stays solid until the live page, which it matches, is back over it. */}
      {/* The fades start a moment late: the native view is only hidden a frame or two after this mounts, and would cover them. */}
      <div
        class={cn('pointer-events-none absolute inset-0', open ? 'animate-[fade-in_0.24s_ease-out_0.06s_both]' : 'animate-[fade-out_0.18s_ease-in_both]')}
        onAnimationEnd={presence.onAnimationEnd}
      >
        {/* The dim goes from 20% to 40% and back. Each layer starts at the other's level, so there is no jump or flash. */}
        {!box && <div class={cn('absolute inset-0 bg-scrim/20', hadBox.current && 'animate-[dim-back_0.35s_ease-out_both]')} />}
        {/* The huge shadow dims everything around the box. */}
        {box && (
          <div
            class="absolute animate-[dim-box_0.35s_ease-out_both] border-2 border-primary shadow-[0_0_0_9999px_color-mix(in_srgb,var(--scrim)_40%,transparent)]"
            style={{ left: box.x, top: box.y, width: box.width, height: box.height }}
          />
        )}
        <div
          class={cn(
            'relative mx-auto mt-3 w-fit rounded-full bg-foreground px-3 py-1 text-xs text-background shadow-md',
            open && !box ? 'animate-[hint-in_0.28s_var(--ease)_0.1s_both]' : 'animate-[hint-out_0.15s_ease-in_both]'
          )}
        >
          {copy.pane.area.hint}
        </div>
      </div>
      {card.mounted && (
        <div
          class="popover-motion absolute flex cursor-auto flex-col gap-1.5 rounded-lg border bg-card p-2 shadow-lg"
          data-state={card.state}
          data-side={last.current.side}
          onAnimationEnd={card.onAnimationEnd}
          style={{ left: last.current.x, top: last.current.y, width: POPUP.width }}
          onPointerDown={(e) => e.stopPropagation()}
        >
          <div class="px-1 text-[13px] font-semibold">{copy.pane.area.ask(persona)}</div>
          <textarea
            ref={input}
            rows={3}
            value={question}
            placeholder={copy.pane.area.example}
            aria-label={copy.pane.area.ask(persona)}
            class="w-full resize-none bg-transparent px-1 text-[13px] outline-none"
            onInput={(e) => setQuestion((e.target as HTMLTextAreaElement).value)}
            onKeyDown={(e) => {
              if (e.key !== 'Enter' || e.shiftKey || e.isComposing) {
                return;
              }

              e.preventDefault();
              void submit();
            }}
          />
          <div class="flex justify-end">
            <Button size="icon" aria-label={copy.common.send} title={copy.common.send} disabled={!question.trim() || sending} onClick={() => void submit()}>
              <ArrowUp size={14} />
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
