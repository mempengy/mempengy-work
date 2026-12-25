import hljs from 'highlight.js/lib/common';
import { Bug, Check, ChevronDown, ChevronRight, Copy, Plus } from 'lucide-preact';
import { useEffect, useMemo, useState } from 'preact/hooks';
import { cn } from '../../../src/feature-api/renderer';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Tip } from '@/components/ui/tooltip';
import type { CommentThread, DiffFile, DiffHunk, DiffLayout, DiffLine, DiffSide, PrivateNote, ReviewSource } from '../common/types';
import { copy } from '../copy';
import { CommentThreadCard, PendingDraftCard } from './CommentThreadCard';
import { StandaloneNoteCard } from './StandaloneNoteCard';
import { diffstatSquares, linePrefix, measureDiff, SQUARE_CLASS, STATUS_DOT } from './diffCardHelpers';
import { buildSplitRows, countHiddenLines, hunkSection, mapChangedWords, type SplitRow, type WordSegments } from './diffRows';
import { openPendingDraftBox, pendingDraftBoxes, revealRequest } from './state';

const EXT_LANG: Record<string, string> = {
  ts: 'typescript',
  tsx: 'typescript',
  mts: 'typescript',
  js: 'javascript',
  jsx: 'javascript',
  py: 'python',
  rb: 'ruby',
  rs: 'rust',
  go: 'go',
  java: 'java',
  kt: 'kotlin',
  md: 'markdown',
  yml: 'yaml',
  yaml: 'yaml',
  json: 'json',
  css: 'css',
  html: 'xml',
  sh: 'bash',
  sql: 'sql'
};

function languageFor(path: string): string | undefined {
  const ext = (path.split('.').pop() ?? '').toLowerCase();
  const lang = EXT_LANG[ext] ?? ext;

  return lang && hljs.getLanguage(lang) ? lang : undefined;
}

export function DiffFileCard({
  sessionId,
  source,
  file,
  layout,
  isViewed,
  showPrivateNotes,
  threads,
  privateNotes,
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
  onToggleViewed: (viewed: boolean) => void;
}) {
  const [isCollapsed, setIsCollapsed] = useState(isViewed);
  const [isPathCopied, setIsPathCopied] = useState(false);
  const [isLargeConfirmed, setIsLargeConfirmed] = useState(false);
  const { lineCount, isLarge } = useMemo(() => measureDiff(file), [file]);
  const language = useMemo(() => languageFor(file.path), [file.path]);
  const fileDrafts = pendingDraftBoxes.value.filter((box) => box.filePath === file.path);
  const reveal = revealRequest.value;
  const findingCount = showPrivateNotes ? privateNotes.filter((note) => note.role === 'assistant' && note.remoteThreadId === null).length : 0;
  const lastSlash = file.path.lastIndexOf('/');
  const directory = lastSlash === -1 ? '' : file.path.slice(0, lastSlash + 1);
  const fileName = lastSlash === -1 ? file.path : file.path.slice(lastSlash + 1);

  useEffect(() => {
    if (reveal?.filePath === file.path) {
      setIsCollapsed(false);
    }
  }, [reveal?.token, reveal?.filePath, file.path]);

  const highlight = (text: string): string | null => {
    if (!language || !text) {
      return null;
    }

    try {
      return hljs.highlight(text, { language, ignoreIllegals: true }).value;
    } catch {
      return null;
    }
  };

  const renderPart = (text: string) => {
    const html = highlight(text);

    return html ? <span dangerouslySetInnerHTML={{ __html: html }} /> : <span>{text}</span>;
  };

  const renderCode = (entry: DiffLine, segments: WordSegments | undefined) => {
    if (!segments) {
      return renderPart(entry.content);
    }

    return (
      <>
        {renderPart(segments.prefix)}
        <span class={cn('rounded-[3px]', entry.kind === 'add' ? 'bg-success/25' : 'bg-danger/25')}>{renderPart(segments.changed)}</span>
        {renderPart(segments.suffix)}
      </>
    );
  };

  const openLineDraft = (side: DiffSide, line: number) => {
    openPendingDraftBox({
      id: `line-${file.path}-${side}-${line}`,
      filePath: file.path,
      side,
      line,
      initialBody: '',
      initialMode: source === 'git' ? 'public' : 'private'
    });
  };

  const copyPath = () => {
    void navigator.clipboard.writeText(file.path).then(() => {
      setIsPathCopied(true);
      setTimeout(() => setIsPathCopied(false), 1500);
    });
  };

  const renderLineAttachments = (entry: DiffLine) => {
    const side: DiffSide = entry.kind === 'del' ? 'old' : 'new';
    const lineNum = side === 'old' ? entry.oldLine : entry.newLine;
    if (lineNum === null) {
      return null;
    }

    const lineThreads = threads.filter((thread) => thread.side === side && thread.lineStart === lineNum);
    const standalone = showPrivateNotes ? privateNotes.filter((note) => note.remoteThreadId === null && note.side === side && note.line === lineNum) : [];
    const lineDrafts = fileDrafts.filter((box) => box.side === side && box.line === lineNum);

    if (lineThreads.length === 0 && standalone.length === 0 && lineDrafts.length === 0) {
      return null;
    }

    return (
      <>
        {lineThreads.map((thread) => (
          <CommentThreadCard
            key={thread.id}
            sessionId={sessionId}
            source={source}
            thread={thread}
            privateNotes={privateNotes.filter((note) => note.remoteThreadId === thread.id)}
            showPrivateNotes={showPrivateNotes}
          />
        ))}
        {standalone.map((note) => (
          <StandaloneNoteCard key={note.id} sessionId={sessionId} source={source} note={note} />
        ))}
        {lineDrafts.map((box) => (
          <PendingDraftCard key={box.id} sessionId={sessionId} source={source} box={box} />
        ))}
      </>
    );
  };

  const renderAddButton = (side: DiffSide, line: number) => (
    <button
      type="button"
      title={copy.diff.addLineComment}
      onClick={() => openLineDraft(side, line)}
      class="absolute left-0.5 top-0.5 z-10 grid size-5 place-items-center rounded bg-primary text-primary-foreground opacity-0 shadow-card transition-opacity focus-visible:opacity-100 group-hover:opacity-100"
    >
      <Plus size={12} />
    </button>
  );

  const renderUnifiedLine = (entry: DiffLine, key: string, segments: WordSegments | undefined) => {
    const side: DiffSide = entry.kind === 'del' ? 'old' : 'new';
    const targetLine = side === 'old' ? entry.oldLine : entry.newLine;
    const isAdd = entry.kind === 'add';
    const isDel = entry.kind === 'del';
    const gutterClass = cn(
      'relative w-11 shrink-0 select-none pr-2 text-right text-muted-foreground/70',
      isAdd && 'bg-success/15 text-success/80',
      isDel && 'bg-danger/15 text-danger/80'
    );

    return (
      <div key={key}>
        <div class={cn('group flex items-stretch', isAdd && 'bg-success/10', isDel && 'bg-danger/10')}>
          <div class={gutterClass}>{entry.oldLine ?? ''}</div>
          <div class={gutterClass}>
            {targetLine !== null && renderAddButton(side, targetLine)}
            {entry.newLine ?? ''}
          </div>
          <div class="flex-1 whitespace-pre px-3">
            <span class="select-none text-muted-foreground/60">{`${linePrefix(entry.kind)} `}</span>
            {renderCode(entry, segments)}
          </div>
        </div>
        {renderLineAttachments(entry)}
      </div>
    );
  };

  const renderSplitCell = (entry: DiffLine | null, tone: DiffSide, segments: WordSegments | undefined, hasDivider: boolean) => {
    if (!entry) {
      return (
        <>
          <div class={cn('bg-muted/70', hasDivider && 'border-l')} />
          <div class="bg-muted/70" />
        </>
      );
    }

    const lineNumber = tone === 'old' ? entry.oldLine : entry.newLine;
    const isAdd = entry.kind === 'add';
    const isDel = entry.kind === 'del';
    // A context line shows on both sides, so only the new side gets the comment button.
    const canComment = lineNumber !== null && !(entry.kind === 'context' && tone === 'old');

    return (
      <>
        <div
          class={cn(
            'relative select-none pr-2 text-right text-muted-foreground/70',
            hasDivider && 'border-l',
            isAdd && 'bg-success/15 text-success/80',
            isDel && 'bg-danger/15 text-danger/80'
          )}
        >
          {canComment && renderAddButton(tone, lineNumber)}
          {lineNumber ?? ''}
        </div>
        <div class={cn('min-w-0 whitespace-pre-wrap break-words px-2', isAdd && 'bg-success/10', isDel && 'bg-danger/10')}>{renderCode(entry, segments)}</div>
      </>
    );
  };

  const renderSplitRow = (row: SplitRow, key: string, segmentsByLine: Map<DiffLine, WordSegments>) => {
    const attachmentEntries = row.left && row.left === row.right ? [row.left] : [row.left, row.right].filter((entry): entry is DiffLine => entry !== null);

    return (
      <div key={key}>
        <div class="group grid grid-cols-[2.75rem_minmax(0,1fr)_2.75rem_minmax(0,1fr)]">
          {renderSplitCell(row.left, 'old', row.left ? segmentsByLine.get(row.left) : undefined, false)}
          {renderSplitCell(row.right, 'new', row.right ? segmentsByLine.get(row.right) : undefined, true)}
        </div>
        {attachmentEntries.map((entry, i) => (
          <div key={`${key}-attachment-${i}`}>{renderLineAttachments(entry)}</div>
        ))}
      </div>
    );
  };

  const renderHunk = (hunk: DiffHunk, hunkIndex: number) => {
    const hiddenLines = countHiddenLines(hunkIndex === 0 ? null : file.hunks[hunkIndex - 1], hunk);
    const section = hunkSection(hunk.header);
    const rows = buildSplitRows(hunk.lines);
    const segmentsByLine = mapChangedWords(rows);

    return (
      <div key={`${hunk.header}-${hunkIndex}`}>
        <div class="flex h-7 items-center gap-2 border-y bg-muted/60 px-3 font-sans text-[11px] text-muted-foreground">
          {hiddenLines > 0 && <Badge variant="primary">{copy.diff.unchangedLines(hiddenLines)}</Badge>}
          <span class="font-mono">{`@@ -${hunk.oldStart},${hunk.oldCount} +${hunk.newStart},${hunk.newCount}`}</span>
          {section && <span class="truncate font-mono text-muted-foreground/70">{section}</span>}
        </div>
        {layout === 'unified'
          ? hunk.lines.map((entry, lineIndex) => renderUnifiedLine(entry, `${hunkIndex}-${lineIndex}`, segmentsByLine.get(entry)))
          : rows.map((row, rowIndex) => renderSplitRow(row, `${hunkIndex}-${rowIndex}`, segmentsByLine))}
      </div>
    );
  };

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

    return <div class={layout === 'unified' ? 'min-w-max' : undefined}>{file.hunks.map(renderHunk)}</div>;
  };

  return (
    <article id={`file-${file.path}`} class="overflow-clip rounded-xl border bg-card shadow-card">
      <div class="sticky top-0 z-20 flex h-10 items-center gap-2 border-b bg-card px-3 text-xs">
        <button type="button" onClick={() => setIsCollapsed((previous) => !previous)} class="flex min-w-0 items-center gap-2 text-left">
          {isCollapsed ? <ChevronRight size={14} class="shrink-0 text-muted-foreground" /> : <ChevronDown size={14} class="shrink-0 text-muted-foreground" />}
          <span class={cn('size-2 shrink-0 rounded-full', STATUS_DOT[file.status])} title={file.status} />
          <span class="truncate font-mono text-[12px]">
            {file.oldPath && <span class="text-muted-foreground">{`${file.oldPath} → `}</span>}
            <span class="text-muted-foreground">{directory}</span>
            <span class="font-semibold">{fileName}</span>
          </span>
        </button>
        <Tip label={isPathCopied ? copy.diff.pathCopied : copy.diff.copyPath}>
          <button
            type="button"
            aria-label={copy.diff.copyPath}
            onClick={copyPath}
            class="grid size-6 shrink-0 place-items-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            {isPathCopied ? <Check size={13} class="text-success" /> : <Copy size={13} />}
          </button>
        </Tip>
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
          <Checkbox
            checked={isViewed}
            onChange={(e) => {
              const checked = (e.target as HTMLInputElement).checked;
              onToggleViewed(checked);
              if (checked) {
                setIsCollapsed(true);
              }
            }}
          />
          <span>{copy.diff.viewed}</span>
        </label>
      </div>

      {!isCollapsed && <div class={cn('font-mono text-xs leading-6', layout === 'unified' && 'overflow-x-auto')}>{renderBody()}</div>}
    </article>
  );
}
