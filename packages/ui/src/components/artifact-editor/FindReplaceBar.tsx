import { ChevronDown, ChevronRight, ChevronUp, Replace, ReplaceAll, Search, X } from 'lucide-react';
import { useEffect, useRef, type KeyboardEvent as ReactKeyboardEvent, type ReactNode, type RefObject } from 'react';
import { cn } from '@/lib/utils';
import { copy } from '@mempengy/themes/active';
import { Button } from '../ui/button';
import { useAnimatedPresence } from '../ui/motion';
import { Tip } from '../ui/tooltip';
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

function handleFindKeyDown(e: ReactKeyboardEvent, findReplace: FindReplaceState): void {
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

function handleReplaceKeyDown(e: ReactKeyboardEvent, findReplace: FindReplaceState): void {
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

interface ActionButtonProps {
  label: string;
  onClick: () => void;
  disabled?: boolean;
  isPressed?: boolean;
  isExpanded?: boolean;
  className?: string;
  children: ReactNode;
}

function ActionButton({ label, onClick, disabled, isPressed, isExpanded, className: cls, children }: ActionButtonProps) {
  return (
    <Tip label={label} side="bottom">
      <span className="inline-flex shrink-0">
        <Button
          variant="ghost"
          size="icon"
          disabled={disabled}
          aria-label={label}
          aria-pressed={isPressed}
          aria-expanded={isExpanded}
          onClick={onClick}
          className={cn('size-7 rounded transition-colors duration-150', isPressed && 'bg-primary/12 text-primary hover:bg-primary/18 hover:text-primary', cls)}
        >
          {children}
        </Button>
      </span>
    </Tip>
  );
}

function OptionToggle({ label, isActive, onClick, children }: { label: string; isActive: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <Tip label={label} side="bottom">
      <button
        type="button"
        aria-label={label}
        aria-pressed={isActive}
        onClick={onClick}
        className={cn(
          'inline-flex h-6 min-w-6 shrink-0 items-center justify-center rounded px-1 text-[11px] font-medium tracking-tight transition-all duration-150',
          isActive ? 'bg-primary/12 text-primary ring-1 ring-primary/25' : 'text-muted-foreground hover:bg-accent hover:text-foreground'
        )}
      >
        {children}
      </button>
    </Tip>
  );
}

function FindInputWell({ findReplace, findInputRef }: { findReplace: FindReplaceState; findInputRef: RefObject<HTMLInputElement | null> }) {
  const hasNoMatches = Boolean(findReplace.query) && findReplace.matchCount === 0;
  const countLabel = formatCountLabel(findReplace.query, findReplace.matchCount, findReplace.activeIndex);

  return (
    <div
      className={cn(
        'flex h-8 min-w-0 flex-1 items-center gap-1 rounded-md border bg-background/85 pl-2 pr-1 transition-all duration-150',
        'focus-within:border-foreground/30 focus-within:ring-2 focus-within:ring-primary/15 dark:focus-within:border-highlight/30',
        hasNoMatches && 'border-destructive/45 focus-within:border-destructive/60 focus-within:ring-destructive/15'
      )}
    >
      <Search size={13} className="shrink-0 text-muted-foreground/70" />
      <input
        ref={findInputRef}
        value={findReplace.query}
        placeholder={copy.editor.find.findPlaceholder}
        aria-label={copy.editor.find.findPlaceholder}
        className="h-full min-w-0 flex-1 bg-transparent text-[12.5px] text-foreground caret-primary outline-none placeholder:text-muted-foreground/60"
        onChange={(e) => findReplace.setQuery((e.currentTarget as HTMLInputElement).value)}
        onKeyDown={(e) => handleFindKeyDown(e, findReplace)}
      />
      {countLabel && (
        <span className={cn('shrink-0 select-none px-1 text-[11px] font-medium tabular-nums', hasNoMatches ? 'text-destructive' : 'text-muted-foreground')}>
          {countLabel}
        </span>
      )}
      <div className="flex shrink-0 items-center gap-0.5">
        <OptionToggle label={copy.editor.find.matchCase} isActive={findReplace.isCaseSensitive} onClick={findReplace.toggleCaseSensitive}>
          {copy.editor.find.matchCaseShort}
        </OptionToggle>
        <OptionToggle label={copy.editor.find.wholeWord} isActive={findReplace.isWholeWord} onClick={findReplace.toggleWholeWord}>
          {copy.editor.find.wholeWordShort}
        </OptionToggle>
      </div>
    </div>
  );
}

function FindRow({ findReplace, findInputRef }: { findReplace: FindReplaceState; findInputRef: RefObject<HTMLInputElement | null> }) {
  const hasMatches = findReplace.matchCount > 0;

  return (
    <div className="flex items-center gap-1">
      {!findReplace.isReadOnly && (
        <ActionButton label={copy.editor.find.toggleReplace} isExpanded={findReplace.isReplaceExpanded} onClick={findReplace.toggleReplace} className="size-6">
          <ChevronRight size={13} className={cn('transition-transform duration-150', findReplace.isReplaceExpanded && 'rotate-90')} />
        </ActionButton>
      )}
      <FindInputWell findReplace={findReplace} findInputRef={findInputRef} />
      <div className="flex shrink-0 items-center gap-0.5">
        <ActionButton label={copy.editor.find.previous} disabled={!hasMatches} onClick={findReplace.goToPrevious}>
          <ChevronUp size={14} />
        </ActionButton>
        <ActionButton label={copy.editor.find.next} disabled={!hasMatches} onClick={findReplace.goToNext}>
          <ChevronDown size={14} />
        </ActionButton>
        <span className="mx-0.5 h-4 w-px bg-border/80" aria-hidden="true" />
        <ActionButton label={copy.editor.find.close} onClick={findReplace.close}>
          <X size={14} />
        </ActionButton>
      </div>
    </div>
  );
}

function ReplaceRow({ findReplace }: { findReplace: FindReplaceState }) {
  const hasMatches = findReplace.matchCount > 0;

  return (
    <div className="enter-soft flex items-center gap-1 pl-7">
      <div
        className={cn(
          'flex h-8 min-w-0 flex-1 items-center gap-1.5 rounded-md border bg-background/85 pl-2 pr-2 transition-all duration-150',
          'focus-within:border-foreground/30 focus-within:ring-2 focus-within:ring-primary/15 dark:focus-within:border-highlight/30'
        )}
      >
        <Replace size={13} className="shrink-0 text-muted-foreground/70" />
        <input
          value={findReplace.replacement}
          placeholder={copy.editor.find.replacePlaceholder}
          aria-label={copy.editor.find.replacePlaceholder}
          className="h-full min-w-0 flex-1 bg-transparent text-[12.5px] text-foreground caret-primary outline-none placeholder:text-muted-foreground/60"
          onChange={(e) => findReplace.setReplacement((e.currentTarget as HTMLInputElement).value)}
          onKeyDown={(e) => handleReplaceKeyDown(e, findReplace)}
        />
      </div>
      <div className="flex shrink-0 items-center gap-0.5">
        <ActionButton label={copy.editor.find.replace} disabled={!hasMatches} onClick={findReplace.replaceCurrent}>
          <Replace size={14} />
        </ActionButton>
        <ActionButton label={copy.editor.find.replaceAll} disabled={!hasMatches} onClick={findReplace.replaceAll}>
          <ReplaceAll size={14} />
        </ActionButton>
      </div>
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
      className="popover-motion absolute right-3 top-3 z-[46] flex w-[388px] max-w-[calc(100%-24px)] origin-top-right flex-col gap-1.5 rounded-lg border border-border/80 bg-popover/95 p-1.5 shadow-popover backdrop-blur-md"
      role="search"
      aria-label={copy.editor.find.label}
    >
      <FindRow findReplace={findReplace} findInputRef={findInputRef} />
      {findReplace.isReplaceExpanded && <ReplaceRow findReplace={findReplace} />}
    </div>
  );
}
