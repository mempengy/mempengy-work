import { ArrowUp } from 'lucide-react';
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type RefObject } from 'react';
import { DEFAULT_PERSONA, copy } from '@mempengy/shared/feature-api/shared';
import { copy as browserCopy } from '@mempengy/shared/features/browser/copy';
import { submitMessage, ipcErrorMessage, cn, useIsPaneFocused, notice, settings, placeOf, invokeAtPlace } from '@mempengy/feature-api/renderer';
import { areaMessage, boxBetween, cropOf, isSelection, popupAt, type Box, type Point, type Size } from '@mempengy/shared/features/browser/common/area';
import { Button } from '@mempengy/ui/components/ui/button';
import { useAnimatedPresence } from '@mempengy/ui/components/ui/motion';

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
    throw new Error(browserCopy.area.failed);
  }

  return new Uint8Array(await blob.arrayBuffer());
}

/** Send the crop and the question to the chat, or line them up if the agent is busy. */
async function ask(threadId: string, bytes: Uint8Array, text: string) {
  // The picture goes to the place that holds the chat; a local attachment on a cloud chat cannot be mixed in one send.
  const placeId = placeOf(threadId);
  const att = await invokeAtPlace(placeId, 'attachments:add', 'browser-area.png', 'image/png', bytes);
  try {
    const outcome = await submitMessage(threadId, text, [att]);
    if (outcome === 'queueFull') {
      throw new Error(copy.chat.errors.queueFull);
    }
  } catch (e) {
    void invokeAtPlace(placeId, 'attachments:remove', att.id);
    throw e;
  }
}

type Presence = ReturnType<typeof useAnimatedPresence>;

/** Drawing a box over the picture with the pointer. */
function useAreaBox(slotElement: RefObject<HTMLDivElement | null>, isSending: boolean) {
  const start = useRef<Point | null>(null);
  const [box, setBox] = useState<Box | null>(null);
  const [isDrawing, setIsDrawing] = useState(false);
  const hadBox = useRef(false);
  if (box) {
    hadBox.current = true;
  }

  const slot = () => ({ width: slotElement.current!.clientWidth, height: slotElement.current!.clientHeight });
  const at = (e: ReactPointerEvent) => {
    const rect = slotElement.current!.getBoundingClientRect();

    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  };

  const handlers = {
    onPointerDown: (e: ReactPointerEvent) => {
      if (e.button !== 0 || isSending) {
        return;
      }

      e.preventDefault();
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
      start.current = at(e);
      setIsDrawing(true);
    },
    onPointerMove: (e: ReactPointerEvent) => start.current && setBox(boxBetween(start.current, at(e), slot())),
    onPointerUp: (e: ReactPointerEvent) => {
      if (!start.current) {
        return;
      }

      const next = boxBetween(start.current, at(e), slot());
      start.current = null;
      setIsDrawing(false);
      setBox(isSelection(next) ? next : null);
    }
  };

  return { box, isDrawing, hadBox: hadBox.current, slot, handlers };
}

/** Ends the selection on Escape, and when the slot changes size. */
function useLeaveArea(slotElement: RefObject<HTMLDivElement | null>, isOpen: boolean, onClose: () => void) {
  const isFocused = useIsPaneFocused();
  // Escape leaves the mode. Caught first, so it does not also stop the agent's run.
  useEffect(() => {
    if (!isOpen || !isFocused) {
      return;
    }

    const handleKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') {
        return;
      }

      e.preventDefault();
      e.stopPropagation();
      onClose();
    };

    addEventListener('keydown', handleKey, true);

    return () => removeEventListener('keydown', handleKey, true);
  }, [isOpen, isFocused, onClose]);

  // The picture and the box no longer line up once the slot changes size.
  useEffect(() => {
    const el = slotElement.current!;
    const first = { width: el.clientWidth, height: el.clientHeight };
    const watch = new ResizeObserver(() => (el.clientWidth !== first.width || el.clientHeight !== first.height) && onClose());
    watch.observe(el);

    return () => watch.disconnect();
  }, [slotElement, onClose]);
}

/** The dimming, the box and the hint. */
function Shade({ box, hadBox, presence }: { box: Box | null; hadBox: boolean; presence: Presence }) {
  const isOpen = presence.state === 'open';

  return (
    <div
      className={cn('pointer-events-none absolute inset-0', isOpen ? 'animate-[fade-in_0.24s_ease-out_0.06s_both]' : 'animate-[fade-out_0.18s_ease-in_both]')}
      onAnimationEnd={presence.onAnimationEnd}
    >
      {/* The dim goes from 20% to 40% and back. Each layer starts at the other's level, so there is no jump or flash. */}
      {!box && <div className={cn('absolute inset-0 bg-scrim/20', hadBox && 'animate-[dim-back_0.35s_ease-out_both]')} />}
      {/* The huge shadow dims everything around the box. */}
      {box && (
        <div
          className="absolute animate-[dim-box_0.35s_ease-out_both] border-2 border-primary shadow-[0_0_0_9999px_color-mix(in_srgb,var(--scrim)_40%,transparent)]"
          style={{ left: box.x, top: box.y, width: box.width, height: box.height }}
        />
      )}
      <div
        className={cn(
          'relative mx-auto mt-3 w-fit rounded-full bg-foreground px-3 py-1 text-xs text-background shadow-md',
          isOpen && !box ? 'animate-[hint-in_0.28s_var(--ease)_0.1s_both]' : 'animate-[hint-out_0.15s_ease-in_both]'
        )}
      >
        {browserCopy.area.hint}
      </div>
    </div>
  );
}

interface QuestionCardProps {
  card: Presence;
  position: { x: number; y: number; side: string };
  input: RefObject<HTMLTextAreaElement | null>;
  question: string;
  onQuestion: (question: string) => void;
  isSending: boolean;
  onSubmit: () => void;
}

function QuestionCard({ card, position, input, question, onQuestion, isSending, onSubmit }: QuestionCardProps) {
  const persona = settings.value?.profile.personaName ?? DEFAULT_PERSONA;

  return (
    <div
      className="popover-motion absolute flex cursor-auto flex-col gap-1.5 rounded-lg border bg-card p-2 shadow-lg"
      data-state={card.state}
      data-side={position.side}
      onAnimationEnd={card.onAnimationEnd}
      style={{ left: position.x, top: position.y, width: POPUP.width }}
      onPointerDown={(e) => e.stopPropagation()}
    >
      <div className="px-1 text-[13px] font-semibold">{browserCopy.area.ask(persona)}</div>
      <textarea
        ref={input}
        rows={3}
        value={question}
        placeholder={browserCopy.area.example}
        aria-label={browserCopy.area.ask(persona)}
        className="w-full resize-none bg-transparent px-1 text-[13px] outline-none"
        onChange={(e) => onQuestion((e.target as HTMLTextAreaElement).value)}
        onKeyDown={(e) => {
          if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing) {
            return;
          }

          e.preventDefault();
          onSubmit();
        }}
      />
      <div className="flex justify-end">
        <Button size="icon" aria-label={copy.common.send} title={copy.common.send} disabled={!question.trim() || isSending} onClick={onSubmit}>
          <ArrowUp size={14} />
        </Button>
      </div>
    </div>
  );
}

interface AreaAskProps {
  shot: Shot;
  threadId: string;
  tabId: string;
  presence: Presence;
  onClose: () => void;
}

/**
 * Lies over the browser slot while the user picks an area. The native page view paints above HTML, so it is hidden meanwhile
 * and this draws on a picture of the page. Nothing is added to the page itself, so the site cannot read or fake the prompt.
 */
export function AreaAsk({ shot, threadId, tabId, presence, onClose }: AreaAskProps) {
  const open = presence.state === 'open';
  const ref = useRef<HTMLDivElement>(null);
  const [question, setQuestion] = useState('');
  const [sending, setSending] = useState(false);
  const { box, isDrawing, hadBox, slot, handlers } = useAreaBox(ref, sending);
  const input = useRef<HTMLTextAreaElement>(null);
  // The textbox takes the keys as soon as the popup appears.
  useEffect(() => {
    if (box && !isDrawing) {
      input.current?.focus();
    }
  }, [box, isDrawing]);
  useLeaveArea(ref, open, onClose);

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

  const popup = box && !isDrawing && ref.current ? popupAt(box, POPUP, slot()) : null;
  const card = useAnimatedPresence(open && !!popup);
  // Where the popup last was, so it can animate out from there.
  const last = useRef({ x: 0, y: 0, side: 'bottom' });
  if (popup) {
    last.current = { ...popup, side: popup.y < box!.y ? 'top' : 'bottom' };
  }

  return (
    <div
      ref={ref}
      className={cn('absolute inset-0 z-20 cursor-crosshair touch-none select-none overflow-hidden', !open && 'pointer-events-none')}
      {...handlers}
    >
      <img src={shot.image.src} alt="" draggable={false} className="pointer-events-none absolute inset-0 size-full" />
      {/* Only the shading, hint and popup move. The picture stays solid until the live page, which it matches, is back over it. */}
      {/* The fades start a moment late: the native view is only hidden a frame or two after this mounts, and would cover them. */}
      <Shade box={box} hadBox={hadBox} presence={presence} />
      {card.mounted && (
        <QuestionCard
          card={card}
          position={last.current}
          input={input}
          question={question}
          onQuestion={setQuestion}
          isSending={sending}
          onSubmit={() => void submit()}
        />
      )}
    </div>
  );
}
