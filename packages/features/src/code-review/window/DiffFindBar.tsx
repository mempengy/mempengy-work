import { ChevronDown, ChevronUp, Search, X } from 'lucide-react';
import { useEffect, useRef, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { cn } from '@mempengy/feature-api/renderer';
import { Button } from '@mempengy/ui/components/ui/button';
import { useAnimatedPresence } from '@mempengy/ui/components/ui/motion';
import { Tip } from '@mempengy/ui/components/ui/tooltip';
import type { DiffFile } from '@mempengy/shared/features/code-review/common/types';
import { copy } from '@mempengy/shared/features/code-review/copy';
import { closeDiffSearch, diffSearch, setDiffSearchQuery, stepDiffSearch, toggleDiffSearchCase } from './diffSearch';

function handleKeyDown(e: ReactKeyboardEvent): void {
  if (e.key === 'Escape') {
    e.preventDefault();
    e.stopPropagation();
    closeDiffSearch();
  } else if (e.key === 'Enter' || e.key === 'F3') {
    e.preventDefault();
    stepDiffSearch(e.shiftKey ? -1 : 1);
  }
}

/** Floating Cmd/Ctrl+F find bar anchored at the top-right of the diff pane. */
export function DiffFindBar({ files }: { files: readonly DiffFile[] }) {
  const state = diffSearch.value;
  const inputRef = useRef<HTMLInputElement>(null);
  const presence = useAnimatedPresence(state.isOpen);

  useEffect(() => {
    if (state.isOpen) {
      requestAnimationFrame(() => {
        inputRef.current?.focus();
        inputRef.current?.select();
      });
    }
  }, [state.isOpen, state.focusTick]);

  if (!presence.mounted) {
    return null;
  }

  const matchCount = state.matches.length;
  const hasNoMatches = Boolean(state.query) && matchCount === 0;
  let countLabel = '';
  if (state.query) {
    countLabel = matchCount === 0 ? copy.diff.findNoMatches : copy.diff.findCount(state.activeIndex + 1, matchCount);
  }

  return (
    <div
      data-popover="diff-find"
      data-state={presence.state}
      data-side="bottom"
      onAnimationEnd={presence.onAnimationEnd}
      role="search"
      aria-label={copy.diff.findInDiff}
      className="popover-motion absolute right-4 top-3 z-30 flex w-[360px] max-w-[calc(100%-32px)] origin-top-right items-center gap-1 rounded-lg border border-border/80 bg-popover/95 p-1.5 shadow-popover backdrop-blur-md"
    >
      <div
        className={cn(
          'flex h-8 min-w-0 flex-1 items-center gap-1 rounded-md border bg-card pl-2 pr-1 transition-all duration-150',
          'focus-within:border-foreground/30 focus-within:ring-2 focus-within:ring-primary/15',
          hasNoMatches && 'border-danger/45 focus-within:border-danger/60 focus-within:ring-danger/15'
        )}
      >
        <Search size={13} className="shrink-0 text-muted-foreground/70" />
        <input
          ref={inputRef}
          type="text"
          value={state.query}
          placeholder={copy.diff.findPlaceholder}
          aria-label={copy.diff.findPlaceholder}
          className="h-full min-w-0 flex-1 bg-transparent text-[12.5px] text-foreground caret-primary outline-none placeholder:text-muted-foreground/60"
          onChange={(e) => setDiffSearchQuery(files, (e.currentTarget as HTMLInputElement).value)}
          onKeyDown={handleKeyDown}
        />
        {countLabel && (
          <span className={cn('shrink-0 select-none px-1 text-[11px] font-medium tabular-nums', hasNoMatches ? 'text-danger' : 'text-muted-foreground')}>
            {countLabel}
          </span>
        )}
        <Tip label={copy.diff.findMatchCase} side="bottom">
          <button
            type="button"
            aria-label={copy.diff.findMatchCase}
            aria-pressed={state.isCaseSensitive}
            onClick={() => toggleDiffSearchCase(files)}
            className={cn(
              'inline-flex h-6 min-w-6 shrink-0 items-center justify-center rounded px-1 text-[11px] font-medium tracking-tight transition-all duration-150',
              state.isCaseSensitive ? 'bg-primary/12 text-primary ring-1 ring-primary/25' : 'text-muted-foreground hover:bg-accent hover:text-foreground'
            )}
          >
            {copy.diff.findMatchCaseShort}
          </button>
        </Tip>
      </div>
      <div className="flex shrink-0 items-center gap-0.5">
        <Tip label={copy.diff.findPrevious} side="bottom">
          <Button
            variant="ghost"
            size="icon"
            className="size-7"
            disabled={matchCount === 0}
            aria-label={copy.diff.findPrevious}
            onClick={() => stepDiffSearch(-1)}
          >
            <ChevronUp size={14} />
          </Button>
        </Tip>
        <Tip label={copy.diff.findNext} side="bottom">
          <Button variant="ghost" size="icon" className="size-7" disabled={matchCount === 0} aria-label={copy.diff.findNext} onClick={() => stepDiffSearch(1)}>
            <ChevronDown size={14} />
          </Button>
        </Tip>
        <span className="mx-0.5 h-4 w-px bg-border/80" aria-hidden="true" />
        <Tip label={copy.diff.findClose} side="bottom">
          <Button variant="ghost" size="icon" className="size-7" aria-label={copy.diff.findClose} onClick={closeDiffSearch}>
            <X size={14} />
          </Button>
        </Tip>
      </div>
    </div>
  );
}
