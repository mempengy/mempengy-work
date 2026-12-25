import { useSignalEffect } from '@preact/signals';
import { Bug, Check, ChevronDown, ChevronRight, Copy } from 'lucide-preact';
import { memo } from 'preact/compat';
import { useMemo, useRef, useState } from 'preact/hooks';
import { cn } from '../../../src/feature-api/renderer';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Tip } from '@/components/ui/tooltip';
import type { CommentThread, DiffFile, DiffLayout, DiffSide, PrivateNote, ReviewSource } from '../common/types';
import { copy } from '../copy';
import { DiffBody, type DiffBodyContext } from './DiffBody';
import { diffstatSquares, measureDiff, SQUARE_CLASS, STATUS_DOT } from './diffCardHelpers';
import { prepareHunks, type PreparedHunk } from './diffRows';
import { languageFor } from './highlightCache';
import { indexAttachments } from './lineAttachments';
import { openPendingDraftBox, revealRequest } from './state';
import { useFileDrafts } from './useFileDrafts';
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
        class="grid size-6 shrink-0 place-items-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground"
      >
        {isCopied ? <Check size={13} class="text-success" /> : <Copy size={13} />}
      </button>
    </Tip>
  );
}

function FileCardHeader({
  file,
  isCollapsed,
  isViewed,
  findingCount,
  onToggleCollapsed,
  onToggleViewed
}: {
  file: DiffFile;
  isCollapsed: boolean;
  isViewed: boolean;
  findingCount: number;
  onToggleCollapsed: () => void;
  onToggleViewed: (viewed: boolean) => void;
}) {
  const lastSlash = file.path.lastIndexOf('/');
  const directory = lastSlash === -1 ? '' : file.path.slice(0, lastSlash + 1);
  const fileName = lastSlash === -1 ? file.path : file.path.slice(lastSlash + 1);

  return (
    <div class="sticky top-0 z-20 flex h-10 items-center gap-2 border-b bg-card px-3 text-xs shadow-md">
      <button type="button" onClick={onToggleCollapsed} class="flex min-w-0 items-center gap-2 text-left">
        {isCollapsed ? <ChevronRight size={14} class="shrink-0 text-muted-foreground" /> : <ChevronDown size={14} class="shrink-0 text-muted-foreground" />}
        <span class={cn('size-2 shrink-0 rounded-full', STATUS_DOT[file.status])} title={file.status} />
        <span class="truncate font-mono text-[12px]">
          {file.oldPath && <span class="text-muted-foreground">{`${file.oldPath} → `}</span>}
          <span class="text-muted-foreground">{directory}</span>
          <span class="font-semibold">{fileName}</span>
        </span>
      </button>
      <CopyPathButton path={file.path} />
      <span class="shrink-0 font-mono text-[11px] text-success">{`+${file.additions}`}</span>
      <span class="shrink-0 font-mono text-[11px] text-danger">{`−${file.deletions}`}</span>
      <span class="flex shrink-0 gap-0.5" aria-hidden="true">
        {diffstatSquares(file.additions, file.deletions).map((square, i) => (
          <i key={i} class={cn('size-2 rounded-[2px]', SQUARE_CLASS[square])} />
        ))}
      </span>
      <span class="flex-1" />
      {findingCount > 0 && (
        <Badge variant="danger" shape="pill">
          <Bug size={11} class="mr-1" />
          {findingCount}
        </Badge>
      )}
      <label class="flex shrink-0 cursor-pointer items-center gap-1.5 rounded-md px-1.5 py-1 text-muted-foreground hover:bg-accent hover:text-foreground">
        <Checkbox checked={isViewed} onChange={(e) => onToggleViewed((e.target as HTMLInputElement).checked)} />
        <span>{copy.diff.viewed}</span>
      </label>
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
  const bodyRef = useRef<HTMLDivElement>(null);
  const bodyHeight = useRef(0);
  const preparedRef = useRef<PreparedHunk[] | null>(null);
  const isNear = useNearViewport(articleRef, startsNear, () => (bodyHeight.current = bodyRef.current?.offsetHeight ?? bodyHeight.current));
  const { lineCount, isLarge } = useMemo(() => measureDiff(file), [file]);
  const language = useMemo(() => languageFor(file.path), [file.path]);
  const drafts = useFileDrafts(file.path);
  const attachments = useMemo(() => indexAttachments(threads, privateNotes, drafts, showPrivateNotes), [threads, privateNotes, drafts, showPrivateNotes]);
  const findingCount = showPrivateNotes ? privateNotes.filter((note) => note.role === 'assistant' && note.remoteThreadId === null).length : 0;
  const shouldDraw = isNear || isRevealed;

  // Opens and draws the card when a jump to it, or to a finding inside it, asks. Reading the signal here, not while drawing, keeps the other cards still.
  useSignalEffect(() => {
    if (revealRequest.value?.filePath === file.path) {
      setIsCollapsed(false);
      setIsRevealed(true);
    }
  });

  const openLineDraft = (side: DiffSide, line: number) =>
    openPendingDraftBox({
      id: `line-${file.path}-${side}-${line}`,
      filePath: file.path,
      side,
      line,
      initialBody: '',
      initialMode: source === 'git' ? 'public' : 'private'
    });

  const renderBody = () => {
    if (file.isBinary) {
      return <div class="px-4 py-6 text-center font-sans text-xs text-muted-foreground">{copy.diff.binaryFile}</div>;
    }

    if (isLarge && !isLargeConfirmed) {
      return (
        <div class="flex flex-col items-center gap-2 px-4 py-6 font-sans text-xs text-muted-foreground">
          <span>{copy.diff.largeDiff(lineCount)}</span>
          <Button variant="outline" size="sm" onClick={() => setIsLargeConfirmed(true)}>
            {copy.diff.showAnyway}
          </Button>
        </div>
      );
    }

    preparedRef.current ??= prepareHunks(file.hunks);
    const context: DiffBodyContext = { sessionId, source, layout, language, attachments, privateNotes, showPrivateNotes, onAddComment: openLineDraft };

    return (
      <div class={layout === 'unified' ? 'min-w-max' : undefined}>
        <DiffBody hunks={preparedRef.current} context={context} />
      </div>
    );
  };

  const estimatedHeight = lineCount * LINE_HEIGHT + file.hunks.length * SEPARATOR_HEIGHT;

  return (
    <article id={`file-${file.path}`} ref={articleRef} class="overflow-clip rounded-xl border bg-card shadow-card">
      <FileCardHeader
        file={file}
        isCollapsed={isCollapsed}
        isViewed={isViewed}
        findingCount={findingCount}
        onToggleCollapsed={() => setIsCollapsed((previous) => !previous)}
        onToggleViewed={(viewed) => {
          onToggleViewed(file.path, viewed);
          if (viewed) {
            setIsCollapsed(true);
          }
        }}
      />
      {!isCollapsed && (
        <div
          ref={bodyRef}
          class={cn('font-mono text-xs leading-6', layout === 'unified' && 'overflow-x-auto')}
          style={shouldDraw ? undefined : { height: `${bodyHeight.current || estimatedHeight}px` }}
        >
          {shouldDraw && renderBody()}
        </div>
      )}
    </article>
  );
});
