import { useSignalEffect } from '@preact/signals-react';
import { Bug, ChevronDown, Copy } from 'lucide-react';
import { memo, useCallback, useMemo, useRef, useState } from 'react';
import { cn } from '@mempengy/feature-api/renderer';
import { Badge } from '@mempengy/ui/components/ui/badge';
import { Button } from '@mempengy/ui/components/ui/button';
import { Checkbox } from '@mempengy/ui/components/ui/checkbox';
import { AnimatedCheck, Collapse } from '@mempengy/ui/components/ui/motion';
import { Tip } from '@mempengy/ui/components/ui/tooltip';
import type { CommentThread, DiffFile, DiffLayout, DiffSide, PrivateNote, ReviewSource } from '@mempengy/shared/features/code-review/common/types';
import { copy } from '@mempengy/shared/features/code-review/copy';
import { DiffBody, type DiffBodyContext } from './DiffBody';
import { diffstatSquares, measureDiff, SQUARE_CLASS, STATUS_DOT } from './diffCardHelpers';
import { prepareHunks, type PreparedHunk } from './diffRows';
import { languageFor } from './highlightCache';
import { indexAttachments } from './lineAttachments';
import { revealRequest, toggleLineDraft } from './state';
import { useContextExpansion } from './useContextExpansion';
import { useFileDrafts } from './useFileDrafts';
import { useIsStuck } from './useIsStuck';
import { useNearViewport } from './useNearViewport';

const LINE_HEIGHT = 24;
const SEPARATOR_HEIGHT = 28;

function CopyPathButton({ path }: { path: string }) {
  const [isCopied, setIsCopied] = useState(false);
  const copyPath = () => {
    void navigator.clipboard.writeText(path).then(() => {
      setIsCopied(true);
      setTimeout(() => setIsCopied(false), 1500);
    });
  };

  return (
    <Tip label={isCopied ? copy.diff.pathCopied : copy.diff.copyPath}>
      <button
        type="button"
        aria-label={copy.diff.copyPath}
        onClick={copyPath}
        className="grid size-6 shrink-0 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
      >
        {isCopied ? <AnimatedCheck size={13} className="text-success" /> : <Copy size={13} />}
      </button>
    </Tip>
  );
}

function ViewedToggle({ isViewed, onToggle }: { isViewed: boolean; onToggle: (viewed: boolean) => void }) {
  return (
    <label
      className={cn(
        'inline-flex h-6 shrink-0 cursor-pointer items-center gap-1.5 rounded-md border px-2 text-[11.5px] font-medium transition-[background-color,border-color,color] duration-150 ease-[var(--ease)]',
        isViewed
          ? 'border-success/30 bg-success/12 text-success hover:bg-success/18'
          : 'border-border bg-card text-muted-foreground hover:bg-accent hover:text-foreground'
      )}
    >
      <Checkbox checked={isViewed} className="checked:border-success checked:bg-success" onChange={(e) => onToggle((e.target as HTMLInputElement).checked)} />
      <span>{copy.diff.viewed}</span>
    </label>
  );
}

function FileCardHeader({
  file,
  isCollapsed,
  isViewed,
  isStuck,
  findingCount,
  onToggleCollapsed,
  onToggleViewed
}: {
  file: DiffFile;
  isCollapsed: boolean;
  isStuck: boolean;
  isViewed: boolean;
  findingCount: number;
  onToggleCollapsed: () => void;
  onToggleViewed: (viewed: boolean) => void;
}) {
  const lastSlash = file.path.lastIndexOf('/');
  const directory = lastSlash === -1 ? '' : file.path.slice(0, lastSlash + 1);
  const fileName = lastSlash === -1 ? file.path : file.path.slice(lastSlash + 1);

  return (
    <div
      className={cn(
        'sticky top-0 z-20 flex h-10 items-center gap-2 bg-card/95 px-3 text-[13px] backdrop-blur-sm transition-[box-shadow,border-color] duration-200',
        !isCollapsed && 'border-b',
        isStuck ? 'shadow-[0_4px_12px_-4px_oklch(0_0_0_/_0.12)]' : 'shadow-none'
      )}
    >
      <button type="button" onClick={onToggleCollapsed} className="flex min-w-0 items-center gap-2 text-left">
        <ChevronDown
          size={14}
          className={cn('shrink-0 text-muted-foreground transition-transform duration-200 ease-[var(--ease)]', isCollapsed && '-rotate-90')}
        />
        <span className={cn('size-2 shrink-0 rounded-full', STATUS_DOT[file.status])} title={file.status} />
        <span className="truncate text-[13px]">
          {file.oldPath && <span className="text-muted-foreground">{`${file.oldPath} → `}</span>}
          <span className="text-muted-foreground">{directory}</span>
          <span className="font-semibold">{fileName}</span>
        </span>
      </button>
      <CopyPathButton path={file.path} />
      <span className="shrink-0 text-xs tabular-nums text-success">{`+${file.additions}`}</span>
      <span className="shrink-0 text-xs tabular-nums text-danger">{`−${file.deletions}`}</span>
      <span className="flex shrink-0 gap-0.5" aria-hidden="true">
        {diffstatSquares(file.additions, file.deletions).map((square, i) => (
          <i key={i} className={cn('size-2 rounded-[2px]', SQUARE_CLASS[square])} />
        ))}
      </span>
      <span className="flex-1" />
      {findingCount > 0 && (
        <Badge variant="danger" shape="pill">
          <Bug size={11} className="mr-1" />
          {findingCount}
        </Badge>
      )}
      <ViewedToggle isViewed={isViewed} onToggle={onToggleViewed} />
    </div>
  );
}

/**
 * One file of the diff. It is drawn again only when something about this file changes, and it draws its lines only while it
 * is near the reader: far above or below it holds an empty box of the height it had.
 */
export const DiffFileCard = memo(function DiffFileCard({
  sessionId,
  source,
  file,
  layout,
  isViewed,
  showPrivateNotes,
  threads,
  privateNotes,
  startsNear,
  onToggleViewed
}: {
  sessionId: string;
  source: ReviewSource;
  file: DiffFile;
  layout: DiffLayout;
  isViewed: boolean;
  showPrivateNotes: boolean;
  threads: CommentThread[];
  privateNotes: PrivateNote[];
  startsNear: boolean;
  onToggleViewed: (filePath: string, viewed: boolean) => void;
}) {
  const [isCollapsed, setIsCollapsed] = useState(isViewed);
  const [isLargeConfirmed, setIsLargeConfirmed] = useState(false);
  const [isRevealed, setIsRevealed] = useState(false);
  const articleRef = useRef<HTMLElement>(null);
  const sentinelRef = useRef<HTMLDivElement>(null);
  const isStuck = useIsStuck(sentinelRef);
  const bodyRef = useRef<HTMLDivElement>(null);
  const bodyHeight = useRef(0);
  const preparedRef = useRef<PreparedHunk[] | null>(null);
  const isNear = useNearViewport(articleRef, startsNear, () => (bodyHeight.current = bodyRef.current?.offsetHeight ?? bodyHeight.current));
  const { lineCount, isLarge } = useMemo(() => measureDiff(file), [file]);
  const language = useMemo(() => languageFor(file.path), [file.path]);
  const drafts = useFileDrafts(file.path);
  const attachments = useMemo(() => indexAttachments(threads, privateNotes, drafts, showPrivateNotes), [threads, privateNotes, drafts, showPrivateNotes]);
  const findingCount = showPrivateNotes
    ? privateNotes.filter((note) => note.role === 'assistant' && note.remoteThreadId === null && note.parentNoteId === null).length
    : 0;
  const shouldDraw = isNear || isRevealed;

  // Opens and draws the card when a jump to it, or to a finding inside it, asks. Reading the signal here, not while drawing, keeps the other cards still.
  useSignalEffect(() => {
    if (revealRequest.value?.filePath === file.path) {
      setIsCollapsed(false);
      setIsRevealed(true);
    }
  });

  const openLineDraft = (side: DiffSide, line: number) =>
    toggleLineDraft({
      id: `line-${file.path}-${side}-${line}`,
      filePath: file.path,
      side,
      line,
      initialBody: '',
      initialMode: source === 'git' ? 'public' : 'private'
    });

  const getPrepared = useCallback(() => (preparedRef.current ??= prepareHunks(file.hunks)), [file]);
  const expansion = useContextExpansion(sessionId, file.path, getPrepared);

  const renderBody = () => {
    if (file.isBinary) {
      return <div className="px-4 py-6 text-center font-sans text-xs text-muted-foreground">{copy.diff.binaryFile}</div>;
    }

    if (isLarge && !isLargeConfirmed) {
      return (
        <div className="flex flex-col items-center gap-2 px-4 py-6 font-sans text-xs text-muted-foreground">
          <span>{copy.diff.largeDiff(lineCount)}</span>
          <Button variant="outline" size="sm" onClick={() => setIsLargeConfirmed(true)}>
            {copy.diff.showAnyway}
          </Button>
        </div>
      );
    }

    const context: DiffBodyContext = {
      sessionId,
      filePath: file.path,
      source,
      layout,
      language,
      attachments,
      privateNotes,
      showPrivateNotes,
      onAddComment: openLineDraft,
      fills: expansion.fills,
      fileLines: expansion.fileLines,
      expandStatus: expansion.status,
      onExpand: (hunkIndex, direction) => void expansion.expand(hunkIndex, direction),
      onCollapse: expansion.collapse
    };

    return (
      <div className={layout === 'unified' ? 'min-w-max' : undefined}>
        <DiffBody hunks={getPrepared()} context={context} />
      </div>
    );
  };

  const estimatedHeight = lineCount * LINE_HEIGHT + file.hunks.length * SEPARATOR_HEIGHT;

  return (
    <article id={`file-${file.path}`} ref={articleRef} className="relative overflow-clip rounded-xl border bg-card shadow-card">
      <div ref={sentinelRef} className="pointer-events-none absolute inset-x-0 top-0 h-px" aria-hidden="true" />
      <FileCardHeader
        file={file}
        isCollapsed={isCollapsed}
        isViewed={isViewed}
        isStuck={isStuck}
        findingCount={findingCount}
        onToggleCollapsed={() => setIsCollapsed((previous) => !previous)}
        onToggleViewed={(viewed) => {
          onToggleViewed(file.path, viewed);
          if (viewed) {
            setIsCollapsed(true);
          }
        }}
      />
      <Collapse open={!isCollapsed} shouldUnmountClosed>
        <div
          ref={bodyRef}
          className={cn('select-text font-mono text-[12.5px] leading-[24px]', layout === 'unified' && 'overflow-x-auto')}
          style={shouldDraw ? undefined : { height: `${bodyHeight.current || estimatedHeight}px` }}
        >
          {shouldDraw && renderBody()}
        </div>
      </Collapse>
    </article>
  );
});
