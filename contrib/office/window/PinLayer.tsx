import { useEffect, useRef } from 'preact/hooks';
import { usePinState } from './pin-state';
import type { Comment } from '../../../src/shared/ipc';
import { copy } from '../../../src/themes/active';
import { flushEditors } from '../../../src/renderer/src/components/editor-state';
import { DraftCard, ThreadCard, movePin } from './pin-cards';
import { PinPuck } from './PinPuck';
import { pinLabel, puckNumbers, slideOf } from './pin-labels';
import { CANVAS, useCanvasBox, useSlidePosition } from './use-deck-view';
import { useCommentsStore } from '../../../src/renderer/src/components/pane-view';
import { useIsPaneFocused } from '../../../src/renderer/src/pane-context';

/** Escape stops placing in the focused split pane, and another slide or another file starts afresh. */
function usePlacingEnds(docId: number, slide: number) {
  const { isPlacingPin, pinDraft, cancelPlacing } = usePinState();
  const isFocused = useRef(true);
  isFocused.current = useIsPaneFocused();
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && isFocused.current && (isPlacingPin.peek() || pinDraft.peek())) {
        e.preventDefault();
        cancelPlacing();
      }
    };

    document.addEventListener('keydown', onKey, true);

    return () => document.removeEventListener('keydown', onKey, true);
  }, [isPlacingPin, pinDraft, cancelPlacing]);
  useEffect(() => cancelPlacing, [docId, cancelPlacing]);
  useEffect(() => {
    if (pinDraft.peek() && pinDraft.peek()!.slide !== slide) {
      cancelPlacing();
    }
  }, [slide, pinDraft, cancelPlacing]);
}

/** Scrolling the slide puts away whatever is open beside a puck. A card's own scrolling is outside `root`. */
function useScrollDismiss(root: { current: HTMLElement | null }) {
  const { selectComment } = useCommentsStore();
  const { cancelPlacing } = usePinState();
  useEffect(() => {
    const element = root.current;
    const onWheel = (e: WheelEvent) => {
      const canvas = element?.querySelector(CANVAS);
      if (canvas && (e.target === canvas || (e.target as Node).contains(canvas))) {
        selectComment(null);
        cancelPlacing();
      }
    };

    element?.addEventListener('wheel', onWheel, { capture: true, passive: true });

    return () => element?.removeEventListener('wheel', onWheel, { capture: true });
    // oxlint-disable-next-line react/exhaustive-deps -- `root` is a ref
  }, []);
}

/** Comment pucks over the slide on screen, and the click that places a new one. `root` holds the editor. */
export function PinLayer({ threadId, docId, root }: { threadId: string; docId: number; root: { current: HTMLElement | null } }) {
  const store = useCommentsStore();
  const { comments, selectComment, selectedComment } = store;
  const { isPlacingPin, pinDraft } = usePinState();
  const { slide } = useSlidePosition();
  const numbers = puckNumbers(comments.value);
  const pucks = comments.value.filter((comment) => numbers.has(comment.id) && slideOf(comment) === slide);
  const draft = pinDraft.value;
  const isPlacing = isPlacingPin.value;
  const box = useCanvasBox(root, isPlacing || !!draft || pucks.length > 0);
  usePlacingEnds(docId, slide);
  useScrollDismiss(root);

  if (!box || !slide) {
    return null;
  }

  const selected = pucks.find((comment) => comment.id === selectedComment.value);
  const move = async (comment: Comment, at: { x: number; y: number }) => {
    await flushEditors();
    await movePin(store, threadId, comment, { slide, at });
  };

  return (
    <div class="pointer-events-none absolute inset-0 z-20 overflow-hidden">
      {isPlacing && (
        <div class="absolute inset-x-0 top-3 flex justify-center">
          <span class="rounded-full bg-foreground px-3.5 py-1.5 text-xs text-background">{copy.editor.slides.placeHint}</span>
        </div>
      )}
      <div
        class={isPlacing ? 'pointer-events-auto absolute cursor-crosshair' : 'absolute'}
        style={{ left: box.left, top: box.top, width: box.width, height: box.height }}
        onClick={async (e) => {
          if (!isPlacingPin.peek() || e.target !== e.currentTarget) {
            return;
          }

          const at = { x: e.offsetX / box.width, y: e.offsetY / box.height };
          isPlacingPin.value = false;
          selectComment(null);
          // The stored file has to hold what is on screen before the pin is read from it.
          await flushEditors();
          pinDraft.value = { slide, at };
        }}
      >
        {pucks.map((comment) => (
          <PinPuck
            key={comment.id}
            label={String(numbers.get(comment.id))}
            name={copy.editor.slides.puck(numbers.get(comment.id)!, pinLabel(comment))}
            at={comment.pin!.at!}
            isSelected={comment.id === selectedComment.value}
            onPick={() => selectComment(comment.id === selectedComment.peek() ? null : comment.id)}
            onMove={(at) => move(comment, at)}
          />
        ))}
        {draft && <PinPuck label="+" name={copy.editor.slides.newPin} at={draft.at} />}
      </div>
      {draft && <DraftCard threadId={threadId} docId={docId} slide={draft.slide} at={draft.at} box={box} within={root.current} />}
      {!draft && selected && (
        <ThreadCard
          key={selected.id}
          threadId={threadId}
          thread={selected}
          replies={comments.value.filter((comment) => comment.parentId === selected.id)}
          box={box}
          within={root.current}
        />
      )}
    </div>
  );
}
