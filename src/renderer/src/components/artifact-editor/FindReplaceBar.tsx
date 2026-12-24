import { ChevronDown, ChevronRight, ChevronUp, Replace, ReplaceAll, X } from 'lucide-preact';
import type { RefObject } from 'preact';
import { useEffect, useRef } from 'preact/hooks';
import { cn } from '@/lib/utils';
import { copy } from '../../../../themes/active';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { useAnimatedPresence } from '../ui/motion';
import type { FindReplaceState } from './use-find-replace';

function formatCountLabel(query: string, matchCount: number, activeIndex: number): string {
  if (!query) {
    return '';
  }

  if (matchCount === 0) {
    return copy.editor.find.noMatches;
  }

  return copy.editor.find.count(activeIndex + 1, matchCount);
}

function handleFindKeyDown(e: KeyboardEvent, findReplace: FindReplaceState): void {
  if (e.key === 'Escape') {
    e.preventDefault();
    findReplace.close();
  } else if (e.key === 'Enter' || e.key === 'F3') {
    e.preventDefault();
    if (e.shiftKey) {
      findReplace.goToPrevious();
    } else {
      findReplace.goToNext();
    }
  }
}

function handleReplaceKeyDown(e: KeyboardEvent, findReplace: FindReplaceState): void {
  if (e.key === 'Escape') {
    e.preventDefault();
    findReplace.close();
  } else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
    e.preventDefault();
    findReplace.replaceAll();
  } else if (e.key === 'Enter') {
    e.preventDefault();
    findReplace.replaceCurrent();
  }
}

function FindRow({ findReplace, findInputRef }: { findReplace: FindReplaceState; findInputRef: RefObject<HTMLInputElement | null> }) {
  const hasMatches = findReplace.matchCount > 0;
  const countLabel = formatCountLabel(findReplace.query, findReplace.matchCount, findReplace.activeIndex);

  return (
    <div class="flex items-center gap-1">
      {!findReplace.isReadOnly && (
        <Button
          variant="ghost"
          size="icon"
          class="size-6 shrink-0"
          title={copy.editor.find.toggleReplace}
          aria-label={copy.editor.find.toggleReplace}
          aria-expanded={findReplace.isReplaceExpanded}
          onClick={findReplace.toggleReplace}
        >
          {findReplace.isReplaceExpanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
        </Button>
      )}
      <Input
        ref={findInputRef}
        value={findReplace.query}
        placeholder={copy.editor.find.findPlaceholder}
        aria-label={copy.editor.find.findPlaceholder}
        class="h-7 min-w-0 flex-1 px-2 text-xs"
        onInput={(e) => findReplace.setQuery((e.currentTarget as HTMLInputElement).value)}
        onKeyDown={(e) => handleFindKeyDown(e, findReplace)}
      />
      <Button
        variant="ghost"
        size="icon"
        class={cn('size-6 shrink-0 text-[11px] font-semibold', findReplace.isCaseSensitive && 'bg-accent text-foreground')}
        title={copy.editor.find.matchCase}
        aria-label={copy.editor.find.matchCase}
        aria-pressed={findReplace.isCaseSensitive}
        onClick={findReplace.toggleCaseSensitive}
      >
        {copy.editor.find.matchCaseShort}
      </Button>
      <Button
        variant="ghost"
        size="icon"
        class={cn('size-6 shrink-0 text-[11px] font-semibold', findReplace.isWholeWord && 'bg-accent text-foreground')}
        title={copy.editor.find.wholeWord}
        aria-label={copy.editor.find.wholeWord}
        aria-pressed={findReplace.isWholeWord}
        onClick={findReplace.toggleWholeWord}
      >
        {copy.editor.find.wholeWordShort}
      </Button>
      <span class="min-w-[44px] shrink-0 text-center text-[10px] tabular-nums text-muted-foreground">{countLabel}</span>
      <Button
        variant="ghost"
        size="icon"
        class="size-6 shrink-0"
        title={copy.editor.find.previous}
        aria-label={copy.editor.find.previous}
        disabled={!hasMatches}
        onClick={findReplace.goToPrevious}
      >
        <ChevronUp size={13} />
      </Button>
      <Button
        variant="ghost"
        size="icon"
        class="size-6 shrink-0"
        title={copy.editor.find.next}
        aria-label={copy.editor.find.next}
        disabled={!hasMatches}
        onClick={findReplace.goToNext}
      >
        <ChevronDown size={13} />
      </Button>
      <Button
        variant="ghost"
        size="icon"
        class="size-6 shrink-0"
        title={copy.editor.find.close}
        aria-label={copy.editor.find.close}
        onClick={findReplace.close}
      >
        <X size={13} />
      </Button>
    </div>
  );
}

function ReplaceRow({ findReplace }: { findReplace: FindReplaceState }) {
  const hasMatches = findReplace.matchCount > 0;

  return (
    <div class="flex items-center gap-1 pl-7">
      <Input
        value={findReplace.replacement}
        placeholder={copy.editor.find.replacePlaceholder}
        aria-label={copy.editor.find.replacePlaceholder}
        class="h-7 min-w-0 flex-1 px-2 text-xs"
        onInput={(e) => findReplace.setReplacement((e.currentTarget as HTMLInputElement).value)}
        onKeyDown={(e) => handleReplaceKeyDown(e, findReplace)}
      />
      <Button
        variant="ghost"
        size="icon"
        class="size-7 shrink-0"
        title={copy.editor.find.replace}
        aria-label={copy.editor.find.replace}
        disabled={!hasMatches}
        onClick={findReplace.replaceCurrent}
      >
        <Replace size={13} />
      </Button>
      <Button
        variant="ghost"
        size="icon"
        class="size-7 shrink-0"
        title={copy.editor.find.replaceAll}
        aria-label={copy.editor.find.replaceAll}
        disabled={!hasMatches}
        onClick={findReplace.replaceAll}
      >
        <ReplaceAll size={13} />
      </Button>
    </div>
  );
}

/** Floating find-and-replace bar anchored at the top-right of a document. */
export function FindReplaceBar({ findReplace }: { findReplace: FindReplaceState }) {
  const findInputRef = useRef<HTMLInputElement>(null);
  const presence = useAnimatedPresence(findReplace.isOpen);

  useEffect(() => {
    if (findReplace.isOpen) {
      findInputRef.current?.focus();
      findInputRef.current?.select();
    }
  }, [findReplace.isOpen, findReplace.focusTick]);

  if (!presence.mounted) {
    return null;
  }

  return (
    <div
      data-popover="find"
      data-state={presence.state}
      data-side="bottom"
      onAnimationEnd={presence.onAnimationEnd}
      class="popover-motion absolute right-3 top-2 z-[46] flex w-[340px] max-w-[calc(100%-24px)] origin-top-right flex-col gap-1.5 rounded-lg border bg-popover p-2 shadow-popover"
      role="search"
      aria-label={copy.editor.find.label}
    >
      <FindRow findReplace={findReplace} findInputRef={findInputRef} />
      {findReplace.isReplaceExpanded && <ReplaceRow findReplace={findReplace} />}
    </div>
  );
}
