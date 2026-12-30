import { ArrowDown, Copy, Search, WrapText, X } from 'lucide-react';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { api } from '@/api';
import { cn } from '@/lib/utils';
import { isErrorLine, isWarningLine, toLines } from '@mempengy/shared/job-log';
import { Button } from '../ui/button';
import { copy } from '@mempengy/themes/active';

const SHOWN_CHARACTERS = 100_000;
const KEPT_CHARACTERS = 1024 * 1024; // as much as the main process keeps of one job

/** The text of one job, fetched by offset so a long log is read in pieces. */
function useJobText(id: string, running: boolean, limit: number) {
  const [output, setOutput] = useState({ text: '', isCut: false, droppedCount: 0 });

  useEffect(() => {
    let isStopped = false;
    let isPulling = false;
    let next = 0;
    setOutput({ text: '', isCut: false, droppedCount: 0 });
    const pull = async () => {
      if (isPulling) {
        return;
      }

      isPulling = true;
      const chunk = await api.jobs.output(id, next).catch(() => null);
      isPulling = false;
      if (isStopped || !chunk) {
        return;
      }

      next = chunk.next;
      if (chunk.text) {
        setOutput((previous) => {
          const text = previous.text + chunk.text;
          const dropped = text.slice(0, Math.max(0, text.length - limit));

          return {
            text: text.slice(dropped.length),
            isCut: previous.isCut || chunk.skipped > 0 || dropped.length > 0,
            droppedCount: previous.droppedCount + dropped.split('\n').length - 1
          };
        });
      }
    };

    void pull();
    const timer = running ? setInterval(pull, 800) : undefined;

    return () => {
      isStopped = true;
      clearInterval(timer);
    };
  }, [id, running, limit]);

  return output;
}

const indexesOf = (lines: string[], isWanted: (line: string) => boolean) => lines.flatMap((line, index) => (isWanted(line) ? [index] : []));

function lineClass(line: string): string {
  if (isErrorLine(line)) {
    return 'bg-destructive/10 text-destructive';
  }

  return isWarningLine(line) ? 'bg-warning/10 text-warning' : '';
}

interface LogLineProps {
  line: string;
  index: number;
  number: number;
  query: string;
  isCurrent: boolean;
  isWrapping: boolean;
}

/** One numbered line of the log, with the searched words marked. */
function LogLine({ line, index, number, query, isCurrent, isWrapping }: LogLineProps) {
  const at = query ? line.toLowerCase().indexOf(query) : -1;

  return (
    <div data-line={index} className={cn('flex', !isWrapping && 'w-max min-w-full', lineClass(line), isCurrent && 'bg-primary/15')}>
      <span className="w-10 shrink-0 select-none pr-3 text-right text-muted-foreground/70">{number}</span>
      <span className={cn('min-w-0 flex-1 pr-3', isWrapping ? 'whitespace-pre-wrap break-words' : 'whitespace-pre')}>
        {at < 0 ? (
          line || ' '
        ) : (
          <>
            {line.slice(0, at)}
            <mark className="bg-warning/40 text-foreground">{line.slice(at, at + query.length)}</mark>
            {line.slice(at + query.length)}
          </>
        )}
      </span>
    </div>
  );
}

/** Follows the end of the log until the reader scrolls away, and counts what arrives meanwhile. */
function useLogScroll(lines: string[], errorIndexes: number[], running: boolean, startAtError: boolean) {
  const [current, setCurrent] = useState(-1);
  const [unseenCount, setUnseenCount] = useState(0);
  const [isAway, setAway] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const isFollowing = useRef(!startAtError);
  const seenCount = useRef(0);
  const hasJumped = useRef(false);

  const jumpTo = (index: number) => {
    const row = box.current?.querySelector<HTMLElement>(`[data-line="${index}"]`);
    if (!box.current || !row) {
      return;
    }

    isFollowing.current = false;
    setAway(true);
    box.current.scrollTop = row.offsetTop - box.current.clientHeight / 3;
    setCurrent(index);
  };

  const followEnd = () => {
    isFollowing.current = true;
    setAway(false);
    setUnseenCount(0);
    if (box.current) {
      box.current.scrollTop = box.current.scrollHeight;
    }
  };

  const onScroll = () => {
    const view = box.current;
    if (!view) {
      return; // a last scroll event of a log that has just been closed
    }

    isFollowing.current = view.scrollHeight - view.scrollTop - view.clientHeight < 8;
    setAway(!isFollowing.current);
    if (isFollowing.current) {
      setUnseenCount(0);
    }
  };

  useLayoutEffect(() => {
    const added = lines.length - seenCount.current;
    seenCount.current = lines.length;
    if (startAtError && !hasJumped.current && errorIndexes.length) {
      hasJumped.current = true;
      jumpTo(errorIndexes[0]);
    } else if (isFollowing.current) {
      followEnd();
    } else if (added > 0 && running) {
      setUnseenCount((count) => count + added);
    }
    // oxlint-disable-next-line react/exhaustive-deps -- runs when the text changes, not when a callback is remade
  }, [lines]);

  return { box, current, setCurrent, unseenCount, isAway, jumpTo, followEnd, onScroll };
}

interface LogToolbarProps {
  command: string;
  query: string;
  isSearching: boolean;
  matchCount: number;
  errorCount: number;
  warningCount: number;
  isWrapping: boolean;
  onQuery: (value: string) => void;
  onToggleSearch: () => void;
  onNextMatch: (step: number) => void;
  onNextError: () => void;
  onNextWarning: () => void;
  onToggleWrap: () => void;
  onCopy: () => void;
}

/** The search box of the log. Enter goes to the next match, Shift+Enter to the one before. */
function FindRow(props: LogToolbarProps) {
  const { query } = props;
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => input.current?.focus(), []);

  return (
    <div className="enter-soft flex h-7 items-center gap-2 text-xs text-muted-foreground">
      <input
        ref={input}
        className="min-w-0 flex-1 bg-transparent text-foreground outline-none placeholder:text-muted-foreground"
        placeholder={copy.pane.jobs.find}
        aria-label={copy.pane.jobs.find}
        value={query}
        onChange={(e) => props.onQuery(e.currentTarget.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            props.onNextMatch(e.shiftKey ? -1 : 1);
          }

          if (e.key === 'Escape') {
            e.stopPropagation();
            props.onToggleSearch();
          }
        }}
      />
      {query && <span className="shrink-0">{copy.pane.jobs.matches(props.matchCount)}</span>}
      <Button variant="ghost" size="icon-xs" aria-label={copy.pane.jobs.closeFind} onClick={props.onToggleSearch}>
        <X size={12} />
      </Button>
    </div>
  );
}

/** The command, which unfolds when clicked, and what can be done with the log. Searching opens a row of its own. */
function LogToolbar(props: LogToolbarProps) {
  const { command, isSearching, errorCount, warningCount, isWrapping } = props;
  const [isExpanded, setExpanded] = useState(false);

  return (
    <div className="shrink-0 py-0.5 pr-2 pl-3">
      <div className="flex flex-wrap items-start gap-1">
        <button
          className={cn(
            'min-w-40 flex-1 py-1 text-left font-mono text-[11px] leading-5',
            isExpanded ? 'max-h-40 overflow-auto whitespace-pre-wrap break-words' : 'truncate'
          )}
          aria-expanded={isExpanded}
          title={isExpanded ? copy.pane.jobs.lessCommand : copy.pane.jobs.fullCommand}
          onClick={() => setExpanded(!isExpanded)}
        >
          <span className="text-muted-foreground">$ </span>
          {command}
        </button>
        <div className="ml-auto flex shrink-0 items-center gap-1">
          {errorCount > 0 && (
            <Button variant="ghost" size="xs" className="text-destructive" onClick={props.onNextError}>
              {copy.pane.jobs.errors(errorCount)}
            </Button>
          )}
          {warningCount > 0 && (
            <Button variant="ghost" size="xs" className="text-warning" onClick={props.onNextWarning}>
              {copy.pane.jobs.warnings(warningCount)}
            </Button>
          )}
          <Button
            variant="ghost"
            size="icon-xs"
            title={copy.pane.jobs.find}
            aria-label={copy.pane.jobs.find}
            aria-pressed={isSearching}
            onClick={props.onToggleSearch}
          >
            <Search size={13} />
          </Button>
          <Button
            variant="ghost"
            size="icon-xs"
            className={cn(isWrapping && 'text-foreground')}
            title={copy.pane.jobs.wrap}
            aria-label={copy.pane.jobs.wrap}
            aria-pressed={isWrapping}
            onClick={props.onToggleWrap}
          >
            <WrapText size={13} />
          </Button>
          <Button variant="ghost" size="icon-xs" title={copy.pane.jobs.copyOutput} aria-label={copy.pane.jobs.copyOutput} onClick={props.onCopy}>
            <Copy size={13} />
          </Button>
        </div>
      </div>
      {isExpanded && (
        <button className="pb-1 text-xs text-muted-foreground underline" onClick={() => void navigator.clipboard.writeText(command)}>
          {copy.pane.jobs.copyCommand}
        </button>
      )}
      {isSearching && <FindRow {...props} />}
    </div>
  );
}

/** Takes the reader back to the end of the log. It rises into view once they have scrolled away. */
function JumpButton({ isShown, unseenCount, onJump }: { isShown: boolean; unseenCount: number; onJump: () => void }) {
  return (
    <button
      className={cn(
        'absolute right-3 bottom-3 flex h-7 min-w-7 items-center justify-center gap-1.5 bg-secondary px-2 text-xs shadow-card transition-[opacity,transform] duration-200 motion-reduce:transition-none',
        !isShown && 'pointer-events-none translate-y-2 opacity-0'
      )}
      tabIndex={isShown ? 0 : -1}
      aria-label={copy.pane.jobs.jumpToEnd}
      onClick={onJump}
    >
      <ArrowDown size={13} />
      {unseenCount > 0 && copy.pane.jobs.newLines(unseenCount)}
    </button>
  );
}

interface JobOutputProps {
  id: string;
  command: string;
  running: boolean;
  /** Open at the first error instead of the end, for a job that failed. */
  startAtError?: boolean;
}

/** Live output of one job, with search, jumps to errors and following that stops when the reader scrolls up. */
export function JobOutput({ id, command, running, startAtError }: JobOutputProps) {
  const [limit, setLimit] = useState(SHOWN_CHARACTERS);
  const [query, setQuery] = useState('');
  const [isSearching, setSearching] = useState(false);
  const needle = query.toLowerCase();
  const [isWrapping, setWrapping] = useState(true);
  const { text, isCut, droppedCount } = useJobText(id, running, limit);
  const lines = useMemo(() => toLines(text), [text]);
  const errorIndexes = useMemo(() => indexesOf(lines, isErrorLine), [lines]);
  const warningIndexes = useMemo(() => indexesOf(lines, isWarningLine), [lines]);
  const matches = useMemo(() => (needle ? indexesOf(lines, (line) => line.toLowerCase().includes(needle)) : []), [lines, needle]);
  const { box, current, setCurrent, unseenCount, isAway, jumpTo, followEnd, onScroll } = useLogScroll(lines, errorIndexes, running, !!startAtError);

  const jumpToNext = (indexes: number[], step = 1) => {
    if (!indexes.length) {
      return;
    }

    const after = step > 0 ? indexes.find((index) => index > current) : [...indexes].reverse().find((index) => index < current);
    jumpTo(after ?? indexes[step > 0 ? 0 : indexes.length - 1]);
  };

  const search = (value: string) => {
    setQuery(value);
    setCurrent(-1);
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <LogToolbar
        command={command}
        query={query}
        isSearching={isSearching}
        matchCount={matches.length}
        errorCount={errorIndexes.length}
        warningCount={warningIndexes.length}
        isWrapping={isWrapping}
        onQuery={search}
        onToggleSearch={() => {
          setSearching(!isSearching);
          search('');
        }}
        onNextMatch={(step) => jumpToNext(matches, step)}
        onNextError={() => jumpToNext(errorIndexes)}
        onNextWarning={() => jumpToNext(warningIndexes)}
        onToggleWrap={() => setWrapping(!isWrapping)}
        onCopy={() => void navigator.clipboard.writeText(lines.join('\n'))}
      />
      <div className="relative min-h-0 flex-1">
        <div ref={box} className="relative h-full overflow-auto py-1 font-mono text-[11px] leading-[18px] select-text" onScroll={onScroll}>
          {isCut && (
            <div className="pb-1 pl-10 font-sans text-muted-foreground">
              {copy.pane.jobs.hidden}{' '}
              {limit < KEPT_CHARACTERS && (
                <button className="underline" onClick={() => setLimit(KEPT_CHARACTERS)}>
                  {copy.pane.jobs.showMore}
                </button>
              )}
            </div>
          )}
          {lines.length === 0 && <div className="pl-3 text-muted-foreground">{running ? copy.pane.jobs.waiting : copy.pane.jobs.noOutput}</div>}
          {lines.map((line, index) => (
            <LogLine
              key={index}
              line={line}
              index={index}
              number={droppedCount + index + 1}
              query={needle}
              isCurrent={index === current}
              isWrapping={isWrapping}
            />
          ))}
        </div>
        <JumpButton isShown={isAway} unseenCount={unseenCount} onJump={followEnd} />
      </div>
    </div>
  );
}
