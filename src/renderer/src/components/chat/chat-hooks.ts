import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import type { RefObject } from 'preact';
import { clearQuotes, splitQuotes } from '@/quotes';
import { forkThread, loadedStateOf, rewindTo, stopRun } from '@/agent';
import { composerFocusTick, settings } from '@/state';
import type { TState } from '../../../../shared/transcript';
import type { RewindPreview } from '../../../../shared/ipc';
import { api } from '@/api';
import { fitHeight } from './fit-height';
import { useComposerKey } from '@/pane-context';
import { usePaneView } from '../pane-view';

type Input = RefObject<HTMLTextAreaElement | null>;

/**
 * Focuses a box that may have just been mounted. Such a box can hold focus without macOS being told there is text to type into,
 * and keys then do nothing until it is clicked. Focus() on a focused box changes nothing, so drop focus first.
 */
function refocus(el: HTMLTextAreaElement) {
  el.blur();
  el.focus();
}

/** What was already in the chat when it was opened shows at once; see Calm. */
export function useCalmSeq(id: string | null) {
  const calm = useRef<{ id: string | null; seq: number | null }>({ id: null, seq: null });
  if (calm.current.id !== id) {
    calm.current = { id, seq: null };
  }

  const loaded = loadedStateOf(id);
  if (calm.current.seq === null && loaded) {
    calm.current.seq = loaded.status === 'running' && loaded.blocks.length <= 1 ? 0 : loaded.seq;
  } // a message just sent in a new chat still animates in

  return { calmSeq: calm.current.seq ?? 0, isLoaded: !!loaded };
}

/** Esc stops the focused chat's run from anywhere, unless a menu or dialog is using it. */
export function useStopOnEscape(threadId: string | null, status: TState['status'], isFocused: boolean) {
  useEffect(() => {
    if (!isFocused) {
      return;
    }

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || document.querySelector('[role=menu],[role=dialog]')) {
        return;
      }

      if (status === 'running' || status === 'approval') {
        void stopRun(threadId);
      }
    };

    addEventListener('keydown', handleKeyDown);

    return () => removeEventListener('keydown', handleKeyDown);
  }, [threadId, status, isFocused]);
}

/** Whether a press went somewhere that takes the cursor itself: the right pane, or a field or editor. */
function isPressElsewhere(target: EventTarget | null) {
  if (!(target instanceof Element)) {
    return false;
  }

  return !!target.closest('[data-right-pane], input, textarea, select, [contenteditable]:not([contenteditable="false"])');
}

/** Focuses the composer when switching chats or starting a new chat (only in the focused split pane), re-pins to the bottom, and fits the textarea to a kept draft. */
export function useComposerFocus(id: string | null, input: Input, follow: () => void, isFocused = true) {
  const composerKey = useComposerKey();
  // Quoted passages belong to the chat as it was opened: changing chats drops them.
  useEffect(() => clearQuotes(composerKey), [composerKey]);
  const focusTick = composerFocusTick.value;
  const view = usePaneView();
  const asked = useRef({ id, focusTick });
  useEffect(() => {
    const focusedBy = view.focusedBy.current;
    view.focusedBy.current = null;
    const isOnlyFocused = asked.current.id === id && asked.current.focusTick === focusTick;
    asked.current = { id, focusTick };
    // A press that focused the pane on its right side, or on a field of its own, keeps the cursor where it went.
    if (!isFocused || (isOnlyFocused && isPressElsewhere(focusedBy))) {
      return;
    }

    follow();
    const fitAndFocus = () => {
      const el = input.current;
      if (!el) {
        return;
      }

      // Not while the onboarding dialog is up: the composer would take the typing meant for it.
      if (settings.value?.onboarded !== false) {
        refocus(el);
      }

      fitHeight(el);
    };

    fitAndFocus();
    const raf = requestAnimationFrame(fitAndFocus);

    return () => cancelAnimationFrame(raf);
    // oxlint-disable-next-line react/exhaustive-deps -- focus and follow only when the chat changes or focus is asked for
  }, [id, focusTick, isFocused]);
}

/** Focuses the composer and fits it to the text just put into it, once that text has rendered. */
export function focusFitted(input: Input) {
  requestAnimationFrame(() => {
    if (!input.current) {
      return;
    }

    refocus(input.current);
    fitHeight(input.current);
  });
}

interface HistoryActionOptions {
  id: string | null;
  input: Input;
  setDraft: (text: string) => void;
  setThreadDraft: (threadId: string, text: string) => void;
}

/** Rewinding to a message and forking from one, with the question asked first when a rewind would put files back. */
export function useHistoryActions({ id, input, setDraft, setThreadDraft }: HistoryActionOptions) {
  const [rewindAsk, setRewindAsk] = useState<{ id: string; idx: number; preview: RewindPreview } | null>(null);
  const doRewind = useCallback(
    (tid: string, idx: number, restoreFiles: boolean) =>
      void rewindTo(tid, idx, restoreFiles).then((outcome) => {
        if (!outcome) {
          return;
        }

        const { question } = splitQuotes(outcome.text);
        setDraft(question || outcome.text);
        // A rewind to the first message moves the box to the new-chat layout: focus it once that has rendered.
        focusFitted(input);
      }),
    // oxlint-disable-next-line react/exhaustive-deps -- `setDraft` writes to the chat named by `id`, so `id` is the dependency that matters
    [id]
  );
  const handleRewind = useCallback(
    (idx: number) => {
      if (!id) {
        return;
      }

      // With file changes to put back, ask first; otherwise rewind straight away.
      void api.threads
        .rewindPreview(id, idx)
        .catch(() => null)
        .then((preview) => (preview?.files.length ? setRewindAsk({ id, idx, preview }) : doRewind(id, idx, false)));
    },
    [id, doRewind]
  );
  const handleFork = useCallback(
    (idx: number, text: string) => {
      if (!id) {
        return;
      }

      void forkThread(id, idx).then((forked) => {
        if (!forked) {
          return;
        }

        const { question } = splitQuotes(text);
        setThreadDraft(forked.id, question || text);
        focusFitted(input);
      });
    },
    // oxlint-disable-next-line react/exhaustive-deps -- the ref and the state setter never change
    [id]
  );

  const chooseRewind = (choice: 'files' | 'chat' | null) => {
    const ask = rewindAsk;
    setRewindAsk(null);
    if (ask && choice) {
      doRewind(ask.id, ask.idx, choice === 'files');
    }
  };

  return { rewindPreview: rewindAsk?.preview ?? null, chooseRewind, handleRewind, handleFork };
}
