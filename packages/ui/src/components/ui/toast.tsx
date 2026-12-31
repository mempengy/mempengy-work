import { AlertCircle, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { copy } from '@mempengy/themes/active';
import { cn } from '@/lib/utils';
import type { Notice } from '../../state/notice';

const DEFAULT_DURATION_MS = 6000;
const EXIT_DURATION_MS = 175;

interface ToastProps {
  message: Notice | null;
  onDismiss: () => void;
  durationMs?: number;
}

function toastMotionClass(isClosing: boolean, isNudging: boolean): string {
  if (isClosing) {
    return 'toast-exit';
  }

  return isNudging ? 'toast-nudge' : 'toast-enter';
}

function useAutoDismiss(isActive: boolean, revision: number, durationMs: number, onDismiss: () => void) {
  const [isPaused, setIsPaused] = useState(false);
  const remainingRef = useRef(durationMs);
  const startedAtRef = useRef(0);
  const timerRef = useRef<number | null>(null);
  const onDismissRef = useRef(onDismiss);
  onDismissRef.current = onDismiss;

  const clearTimer = () => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  };

  useEffect(() => {
    remainingRef.current = durationMs;
    setIsPaused(false);
  }, [revision, durationMs]);

  useEffect(() => {
    clearTimer();
    if (!isActive || isPaused) {
      return;
    }

    startedAtRef.current = Date.now();
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      onDismissRef.current();
    }, remainingRef.current);

    return clearTimer;
  }, [isActive, isPaused, revision]);

  const pause = () => {
    if (isPaused || !isActive) {
      return;
    }

    remainingRef.current = Math.max(0, remainingRef.current - (Date.now() - startedAtRef.current));
    clearTimer();
    setIsPaused(true);
  };

  const resume = () => {
    if (!isPaused || !isActive) {
      return;
    }

    setIsPaused(false);
  };

  return { isPaused, pause, resume };
}

function useToastLifecycle(message: Notice | null, onDismiss: () => void, durationMs: number) {
  const [visibleMessage, setVisibleMessage] = useState<Notice | null>(message);
  const [isClosing, setIsClosing] = useState(false);
  const [revision, setRevision] = useState(0);
  const [isNudging, setIsNudging] = useState(false);
  const exitTimerRef = useRef<number | null>(null);

  useEffect(() => {
    if (exitTimerRef.current !== null) {
      window.clearTimeout(exitTimerRef.current);
      exitTimerRef.current = null;
    }

    if (message) {
      const isReplacing = visibleMessage !== null && !isClosing;
      setVisibleMessage(message);
      setIsClosing(false);
      setRevision((current) => current + 1);
      if (isReplacing) {
        setIsNudging(true);
      }

      return;
    }

    if (visibleMessage) {
      setIsClosing(true);
      exitTimerRef.current = window.setTimeout(() => {
        setVisibleMessage(null);
        setIsClosing(false);
        exitTimerRef.current = null;
      }, EXIT_DURATION_MS);
    }
    // oxlint-disable-next-line react/exhaustive-deps -- `visibleMessage` and `isClosing` are intentionally read at transition time
  }, [message]);

  useEffect(
    () => () => {
      if (exitTimerRef.current !== null) {
        window.clearTimeout(exitTimerRef.current);
      }
    },
    []
  );

  const { isPaused, pause, resume } = useAutoDismiss(Boolean(visibleMessage) && !isClosing, revision, durationMs, onDismiss);

  return { visibleMessage, isClosing, isPaused, revision, isNudging, setIsNudging, pause, resume };
}

/** Prominent top-center snackbar with smooth enter/exit motion and auto-dismiss that pauses on hover or focus. */
export function Toast({ message, onDismiss, durationMs = DEFAULT_DURATION_MS }: ToastProps) {
  const { visibleMessage, isClosing, isPaused, revision, isNudging, setIsNudging, pause, resume } = useToastLifecycle(message, onDismiss, durationMs);
  if (!visibleMessage) {
    return null;
  }

  return (
    <div className="pointer-events-none fixed inset-x-0 top-14 z-[60] flex justify-center px-4">
      <div
        role="alert"
        aria-live="assertive"
        onMouseEnter={pause}
        onMouseLeave={resume}
        onFocus={pause}
        onBlur={resume}
        onAnimationEnd={() => {
          if (isNudging) {
            setIsNudging(false);
          }
        }}
        className={cn(
          'pointer-events-auto relative w-fit max-w-md overflow-hidden rounded-md border border-danger/35 bg-popover shadow-lg',
          toastMotionClass(isClosing, isNudging)
        )}
      >
        <div aria-hidden className="pointer-events-none absolute inset-0 bg-danger/[0.07]" />

        <div className="relative flex items-center gap-2.5 py-2 pl-3 pr-2 text-[13px]">
          <AlertCircle size={15} className={cn('shrink-0 text-danger', typeof visibleMessage !== 'string' && visibleMessage.body && 'mt-0.5 self-start')} />
          {typeof visibleMessage === 'string' ? (
            <span className="min-w-0 flex-1 select-text font-medium leading-snug text-foreground">{visibleMessage}</span>
          ) : (
            <div className="min-w-0 flex-1 select-text space-y-0.5 leading-snug">
              <div className="font-medium text-foreground">{visibleMessage.title}</div>
              {visibleMessage.body && <div className="text-xs text-muted-foreground">{visibleMessage.body}</div>}
            </div>
          )}
          {typeof visibleMessage !== 'string' && visibleMessage.action && (
            <button
              type="button"
              onClick={visibleMessage.action.onClick}
              className="shrink-0 rounded-sm px-2 py-1 text-xs font-medium text-primary transition-colors hover:bg-primary/10"
            >
              {visibleMessage.action.label}
            </button>
          )}
          <button
            type="button"
            aria-label={copy.common.dismiss}
            onClick={onDismiss}
            className="grid size-6 shrink-0 place-items-center rounded-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          >
            <X size={13} />
          </button>
        </div>

        <div aria-hidden className="relative h-[2px] w-full">
          <div
            key={revision}
            className="h-full w-full origin-left bg-danger/50"
            style={{
              animationName: 'toast-progress',
              animationDuration: `${durationMs}ms`,
              animationTimingFunction: 'linear',
              animationFillMode: 'forwards',
              animationPlayState: isPaused || isClosing ? 'paused' : 'running'
            }}
          />
        </div>
      </div>
    </div>
  );
}
