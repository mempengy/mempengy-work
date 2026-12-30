import { ChevronDown, ChevronUp, FoldVertical, Loader2, Plus, UnfoldVertical } from 'lucide-react';
import { Fragment, type ReactNode } from 'react';
import { cn } from '@mempengy/feature-api/renderer';
import type { DiffLayout, DiffLine, DiffSide, PrivateNote, ReviewSource } from '@mempengy/shared/features/code-review/common/types';
import { copy } from '@mempengy/shared/features/code-review/copy';
import { EXPAND_STEP, NO_FILL, openedLines, type ExpandDirection, type GapFill } from './contextLines';
import { linePrefix } from './diffCardHelpers';
import type { PreparedHunk, SplitRow, WordSegments } from './diffRows';
import { diffSearch } from './diffSearch';
import { highlightText } from './highlightCache';
import { anchorOf, lineKey, type AttachmentIndex } from './lineAttachments';
import { LineAttachmentCards } from './LineAttachmentCards';
import type { ExpandStatus } from './useContextExpansion';

export interface DiffBodyContext {
  sessionId: string;
  filePath: string;
  source: ReviewSource;
  layout: DiffLayout;
  language: string | undefined;
  attachments: AttachmentIndex;
  privateNotes: PrivateNote[];
  showPrivateNotes: boolean;
  onAddComment: (side: DiffSide, line: number) => void;
  fills: ReadonlyMap<number, GapFill>;
  fileLines: readonly string[] | null;
  expandStatus: ExpandStatus;
  onExpand: (hunkIndex: number, direction: ExpandDirection) => void;
  onCollapse: (hunkIndex: number) => void;
}

function Code({ text, language }: { text: string; language: string | undefined }) {
  const html = highlightText(language, text);

  return html ? <span dangerouslySetInnerHTML={{ __html: html }} /> : <>{text}</>;
}

function CodeWithSearch({
  text,
  language,
  filePath,
  side,
  lineNumber
}: {
  text: string;
  language: string | undefined;
  filePath: string;
  side: DiffSide;
  lineNumber: number | null;
}) {
  const search = diffSearch.value;
  if (search.isOpen && search.query && lineNumber !== null) {
    const needle = search.isCaseSensitive ? search.query : search.query.toLowerCase();
    const haystack = search.isCaseSensitive ? text : text.toLowerCase();
    if (haystack.includes(needle)) {
      const activeMatch = search.matches[search.activeIndex];
      const nodes: ReactNode[] = [];
      let cursor = 0;
      let occurrence = 0;
      while (cursor <= text.length) {
        const foundAt = haystack.indexOf(needle, cursor);
        if (foundAt === -1) {
          nodes.push(text.slice(cursor));
          break;
        }

        if (foundAt > cursor) {
          nodes.push(text.slice(cursor, foundAt));
        }

        const matchId = `${filePath}:${side}:${lineNumber}:${occurrence}`;
        const isActive = activeMatch?.id === matchId;
        nodes.push(
          <mark key={matchId} data-search-match={matchId} data-active={isActive ? 'true' : undefined} className="cr-search-hit">
            {text.slice(foundAt, foundAt + needle.length)}
          </mark>
        );
        occurrence += 1;
        cursor = foundAt + needle.length;
      }

      return <>{nodes}</>;
    }
  }

  return <Code text={text} language={language} />;
}

function LineCode({
  entry,
  segments,
  language,
  filePath,
  side
}: {
  entry: DiffLine;
  segments: WordSegments | undefined;
  language: string | undefined;
  filePath: string;
  side: DiffSide;
}) {
  const search = diffSearch.value;
  const lineNumber = side === 'old' ? entry.oldLine : entry.newLine;
  const hasSearchHit =
    search.isOpen &&
    Boolean(search.query) &&
    lineNumber !== null &&
    (search.isCaseSensitive ? entry.content : entry.content.toLowerCase()).includes(search.isCaseSensitive ? search.query : search.query.toLowerCase());

  if (!segments || hasSearchHit) {
    return <CodeWithSearch text={entry.content} language={language} filePath={filePath} side={side} lineNumber={lineNumber} />;
  }

  return (
    <>
      <Code text={segments.prefix} language={language} />
      <span
        className={cn('rounded-[3px] px-[1px] ring-1 ring-inset', entry.kind === 'add' ? 'ring-success/20' : 'ring-danger/20')}
        style={{ background: entry.kind === 'add' ? 'var(--diff-add-word)' : 'var(--diff-del-word)' }}
      >
        <Code text={segments.changed} language={language} />
      </span>
      <Code text={segments.suffix} language={language} />
    </>
  );
}

function AddCommentButton({ side, line, isOpen, onAdd }: { side: DiffSide; line: number; isOpen: boolean; onAdd: (side: DiffSide, line: number) => void }) {
  return (
    <button
      type="button"
      title={isOpen ? copy.diff.closeLineComment : copy.diff.addLineComment}
      aria-label={isOpen ? copy.diff.closeLineComment : copy.diff.addLineComment}
      aria-pressed={isOpen}
      onClick={() => onAdd(side, line)}
      className={cn(
        'absolute left-1 top-[3px] z-10 grid size-[18px] place-items-center rounded-[5px] bg-primary text-primary-foreground shadow-card transition-[opacity,transform,background-color] duration-150 ease-[var(--ease-spring)] hover:scale-105 focus-visible:scale-100 focus-visible:opacity-100',
        isOpen ? 'scale-100 opacity-100' : 'scale-90 opacity-0 group-hover:scale-100 group-hover:opacity-100'
      )}
    >
      <Plus size={11} className={cn('transition-transform duration-150 ease-[var(--ease-spring)]', isOpen && 'rotate-45')} />
    </button>
  );
}

function ExpandButton({ label, title, onClick, children }: { label: string; title: string; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      title={title}
      aria-label={title}
      onClick={onClick}
      className="inline-flex h-5 items-center gap-1 rounded border border-border/70 bg-background/70 px-1.5 font-medium text-foreground/75 transition-[background-color,border-color,color] duration-150 hover:border-foreground/20 hover:bg-accent hover:text-foreground"
    >
      {children}
      {label}
    </button>
  );
}

/** What is left of a gap, and the ways to open it: all at once when it is short, else a step from either end or the lot. */
function ExpandControls({
  remaining,
  isFirst,
  status,
  onExpand
}: {
  remaining: number;
  isFirst: boolean;
  status: ExpandStatus;
  onExpand: (direction: ExpandDirection) => void;
}) {
  if (status === 'loading') {
    return <Loader2 size={12} className="animate-spin" />;
  }

  if (remaining <= EXPAND_STEP * 2) {
    return (
      <ExpandButton label={copy.diff.showAllLines(remaining)} title={copy.diff.showLines(remaining)} onClick={() => onExpand('all')}>
        <UnfoldVertical size={11} />
      </ExpandButton>
    );
  }

  return (
    <>
      <ExpandButton label={`+${EXPAND_STEP}`} title={copy.diff.showAbove(EXPAND_STEP)} onClick={() => onExpand('up')}>
        <ChevronUp size={11} />
      </ExpandButton>
      {!isFirst && (
        <ExpandButton label={`+${EXPAND_STEP}`} title={copy.diff.showBelow(EXPAND_STEP)} onClick={() => onExpand('down')}>
          <ChevronDown size={11} />
        </ExpandButton>
      )}
      <ExpandButton label={copy.diff.showAllLines(remaining)} title={copy.diff.showLines(remaining)} onClick={() => onExpand('all')}>
        <UnfoldVertical size={11} />
      </ExpandButton>
    </>
  );
}

function HunkSeparator({
  prepared,
  remaining,
  openedCount,
  isFirst,
  context,
  onExpand,
  onCollapse
}: {
  prepared: PreparedHunk;
  remaining: number;
  openedCount: number;
  isFirst: boolean;
  context: DiffBodyContext;
  onExpand: (direction: ExpandDirection) => void;
  onCollapse: () => void;
}) {
  const { hunk, hiddenLines, section } = prepared;
  const isOpenable = remaining > 0 && context.expandStatus !== 'unavailable';

  return (
    <div className="flex h-7 items-center gap-1.5 border-y bg-muted/50 px-2 font-sans text-xs text-muted-foreground">
      {openedCount > 0 && (
        <ExpandButton label={copy.diff.hideLines(openedCount)} title={copy.diff.hideLinesTitle} onClick={onCollapse}>
          <FoldVertical size={11} />
        </ExpandButton>
      )}
      {isOpenable && <ExpandControls remaining={remaining} isFirst={isFirst} status={context.expandStatus} onExpand={onExpand} />}
      {!isOpenable && remaining > 0 && hiddenLines > 0 && <span className="px-1 font-medium">{copy.diff.unchangedLines(remaining)}</span>}
      <span className="px-1 font-mono text-muted-foreground/70">{`@@ -${hunk.oldStart},${hunk.oldCount} +${hunk.newStart},${hunk.newCount}`}</span>
      {section && <span className="truncate font-mono text-muted-foreground/60">{section}</span>}
    </div>
  );
}

function Attachments({ entry, context }: { entry: DiffLine; context: DiffBodyContext }) {
  const anchor = anchorOf(entry);
  const attachments = anchor ? context.attachments.get(lineKey(anchor.side, anchor.line)) : undefined;
  if (!attachments) {
    return null;
  }

  return (
    <LineAttachmentCards
      sessionId={context.sessionId}
      filePath={context.filePath}
      source={context.source}
      attachments={attachments}
      privateNotes={context.privateNotes}
      showPrivateNotes={context.showPrivateNotes}
    />
  );
}

function lineBackgroundStyle(isAdd: boolean, isDel: boolean) {
  if (isAdd) {
    return { background: 'var(--diff-add-line)' };
  }

  return isDel ? { background: 'var(--diff-del-line)' } : undefined;
}

function gutterBackgroundStyle(isAdd: boolean, isDel: boolean) {
  if (isAdd) {
    return { background: 'var(--diff-add-gutter)' };
  }

  return isDel ? { background: 'var(--diff-del-gutter)' } : undefined;
}

function UnifiedLine({
  entry,
  segments,
  context,
  isOpened = false
}: {
  entry: DiffLine;
  segments: WordSegments | undefined;
  context: DiffBodyContext;
  isOpened?: boolean;
}) {
  const anchor = anchorOf(entry);
  const isCommenting = anchor ? (context.attachments.get(lineKey(anchor.side, anchor.line))?.drafts.length ?? 0) > 0 : false;
  const isAdd = entry.kind === 'add';
  const isDel = entry.kind === 'del';
  const gutter = cn(
    'relative w-11 shrink-0 select-none pr-2 text-right tabular-nums text-muted-foreground/70',
    isAdd && 'text-success/85',
    isDel && 'text-danger/85'
  );
  const actionGutter = cn(
    'relative w-14 shrink-0 select-none pr-2 text-right tabular-nums text-muted-foreground/70',
    isAdd && 'text-success/85',
    isDel && 'text-danger/85'
  );
  const gutterStyle = gutterBackgroundStyle(isAdd, isDel);

  return (
    <>
      <div
        className={cn('group flex items-stretch transition-colors duration-100', !isAdd && !isDel && 'hover:bg-foreground/[0.025]', isOpened && 'cr-wash-in')}
        style={lineBackgroundStyle(isAdd, isDel)}
      >
        <div className={gutter} style={gutterStyle}>
          {entry.oldLine ?? ''}
        </div>
        <div className={actionGutter} style={gutterStyle}>
          {anchor && <AddCommentButton side={anchor.side} line={anchor.line} isOpen={isCommenting} onAdd={context.onAddComment} />}
          {entry.newLine ?? ''}
        </div>
        <div className="flex-1 whitespace-pre px-3">
          <span className="select-none text-muted-foreground/60">{`${linePrefix(entry.kind)} `}</span>
          <LineCode entry={entry} segments={segments} language={context.language} filePath={context.filePath} side={entry.kind === 'del' ? 'old' : 'new'} />
        </div>
      </div>
      <Attachments entry={entry} context={context} />
    </>
  );
}

function SplitCell({
  entry,
  tone,
  segments,
  hasDivider,
  context
}: {
  entry: DiffLine | null;
  tone: DiffSide;
  segments: WordSegments | undefined;
  hasDivider: boolean;
  context: DiffBodyContext;
}) {
  if (!entry) {
    return <div className={cn('diff-empty-cell col-span-2', hasDivider && 'border-l')} />;
  }

  const lineNumber = tone === 'old' ? entry.oldLine : entry.newLine;
  const isAdd = entry.kind === 'add';
  const isDel = entry.kind === 'del';
  // A context line shows on both sides, so only the new side gets the comment button.
  const canComment = lineNumber !== null && !(entry.kind === 'context' && tone === 'old');

  return (
    <>
      <div
        className={cn(
          'relative select-none pr-2 text-right tabular-nums text-muted-foreground/70',
          hasDivider && 'border-l',
          isAdd && 'text-success/85',
          isDel && 'text-danger/85'
        )}
        style={gutterBackgroundStyle(isAdd, isDel)}
      >
        {canComment && (
          <AddCommentButton
            side={tone}
            line={lineNumber}
            isOpen={(context.attachments.get(lineKey(tone, lineNumber))?.drafts.length ?? 0) > 0}
            onAdd={context.onAddComment}
          />
        )}
        {lineNumber ?? ''}
      </div>
      <div
        className={cn('min-w-0 whitespace-pre-wrap break-words px-2 transition-colors duration-100', !isAdd && !isDel && 'group-hover:bg-foreground/[0.025]')}
        style={lineBackgroundStyle(isAdd, isDel)}
      >
        <LineCode entry={entry} segments={segments} language={context.language} filePath={context.filePath} side={tone} />
      </div>
    </>
  );
}

function SplitRowView({
  row,
  segmentsByLine,
  context,
  isOpened = false
}: {
  row: SplitRow;
  segmentsByLine: Map<DiffLine, WordSegments>;
  context: DiffBodyContext;
  isOpened?: boolean;
}) {
  return (
    <>
      <div className={cn('group grid grid-cols-[3.5rem_minmax(0,1fr)_3.5rem_minmax(0,1fr)]', isOpened && 'cr-wash-in')}>
        <SplitCell entry={row.left} tone="old" segments={row.left ? segmentsByLine.get(row.left) : undefined} hasDivider={false} context={context} />
        <SplitCell entry={row.right} tone="new" segments={row.right ? segmentsByLine.get(row.right) : undefined} hasDivider context={context} />
      </div>
      {row.left && <Attachments entry={row.left} context={context} />}
      {row.right && row.right !== row.left && <Attachments entry={row.right} context={context} />}
    </>
  );
}

/** Unchanged lines opened from a gap, drawn like any other context row. */
function OpenedRows({ lines, context, keyPrefix }: { lines: DiffLine[]; context: DiffBodyContext; keyPrefix: string }) {
  return (
    <>
      {lines.map((entry) =>
        context.layout === 'unified' ? (
          <UnifiedLine key={`${keyPrefix}-${entry.newLine}`} entry={entry} segments={undefined} context={context} isOpened />
        ) : (
          <SplitRowView key={`${keyPrefix}-${entry.newLine}`} row={{ left: entry, right: entry }} segmentsByLine={NO_SEGMENTS} context={context} isOpened />
        )
      )}
    </>
  );
}

const NO_SEGMENTS = new Map<DiffLine, WordSegments>();

/** The hunks of a file, as unified lines or split rows, with the unchanged lines between them that have been opened. */
export function DiffBody({ hunks, context }: { hunks: PreparedHunk[]; context: DiffBodyContext }) {
  return (
    <>
      {hunks.map((prepared, hunkIndex) => {
        const opened = context.fileLines
          ? openedLines(prepared, context.fills.get(hunkIndex) ?? NO_FILL, context.fileLines)
          : { top: [], bottom: [], remaining: prepared.hiddenLines };

        return (
          <Fragment key={`${prepared.hunk.header}-${hunkIndex}`}>
            <OpenedRows lines={opened.top} context={context} keyPrefix={`${hunkIndex}-top`} />
            <HunkSeparator
              prepared={prepared}
              remaining={opened.remaining}
              openedCount={prepared.hiddenLines - opened.remaining}
              isFirst={hunkIndex === 0}
              context={context}
              onExpand={(direction) => context.onExpand(hunkIndex, direction)}
              onCollapse={() => context.onCollapse(hunkIndex)}
            />
            <OpenedRows lines={opened.bottom} context={context} keyPrefix={`${hunkIndex}-bottom`} />
            {context.layout === 'unified'
              ? prepared.hunk.lines.map((entry, lineIndex) => (
                  <UnifiedLine key={lineIndex} entry={entry} segments={prepared.segmentsByLine.get(entry)} context={context} />
                ))
              : prepared.rows.map((row, rowIndex) => <SplitRowView key={rowIndex} row={row} segmentsByLine={prepared.segmentsByLine} context={context} />)}
          </Fragment>
        );
      })}
    </>
  );
}
