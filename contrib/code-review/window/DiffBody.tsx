import { ChevronDown, ChevronUp, FoldVertical, Loader2, Plus, UnfoldVertical } from 'lucide-preact';
import { Fragment, type ComponentChildren } from 'preact';
import { cn } from '../../../src/feature-api/renderer';
import type { DiffLayout, DiffLine, DiffSide, PrivateNote, ReviewSource } from '../common/types';
import { copy } from '../copy';
import { EXPAND_STEP, NO_FILL, openedLines, type ExpandDirection, type GapFill } from './contextLines';
import { linePrefix } from './diffCardHelpers';
import type { PreparedHunk, SplitRow, WordSegments } from './diffRows';
import type { ExpandStatus } from './useContextExpansion';
import { highlightText } from './highlightCache';
import { anchorOf, lineKey, type AttachmentIndex } from './lineAttachments';
import { LineAttachmentCards } from './LineAttachmentCards';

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

function LineCode({ entry, segments, language }: { entry: DiffLine; segments: WordSegments | undefined; language: string | undefined }) {
  if (!segments) {
    return <Code text={entry.content} language={language} />;
  }

  return (
    <>
      <Code text={segments.prefix} language={language} />
      <span class={cn('rounded-[3px]', entry.kind === 'add' ? 'bg-success/25' : 'bg-danger/25')}>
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
      aria-pressed={isOpen}
      onClick={() => onAdd(side, line)}
      class={cn(
        'absolute left-0.5 top-0.5 z-10 grid size-5 place-items-center rounded bg-primary text-primary-foreground shadow-card transition-[opacity,transform] duration-150 focus-visible:opacity-100',
        isOpen ? 'rotate-45 opacity-100' : 'opacity-0 group-hover:opacity-100'
      )}
    >
      <Plus size={12} />
    </button>
  );
}

function ExpandButton({ label, title, onClick, children }: { label: string; title: string; onClick: () => void; children: ComponentChildren }) {
  return (
    <button
      type="button"
      title={title}
      aria-label={title}
      onClick={onClick}
      class="inline-flex h-5 items-center gap-1 rounded px-1.5 font-medium text-foreground/70 transition-colors hover:bg-accent hover:text-foreground"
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
    return <Loader2 size={12} class="animate-spin" />;
  }

  if (remaining <= EXPAND_STEP * 2) {
    return (
      <ExpandButton label={copy.diff.unchangedLines(remaining)} title={copy.diff.showLines(remaining)} onClick={() => onExpand('all')}>
        <UnfoldVertical size={12} />
      </ExpandButton>
    );
  }

  return (
    <>
      <ExpandButton label={String(EXPAND_STEP)} title={copy.diff.showAbove(EXPAND_STEP)} onClick={() => onExpand('up')}>
        <ChevronUp size={12} />
      </ExpandButton>
      {!isFirst && (
        <ExpandButton label={String(EXPAND_STEP)} title={copy.diff.showBelow(EXPAND_STEP)} onClick={() => onExpand('down')}>
          <ChevronDown size={12} />
        </ExpandButton>
      )}
      <ExpandButton label={copy.diff.unchangedLines(remaining)} title={copy.diff.showLines(remaining)} onClick={() => onExpand('all')}>
        <UnfoldVertical size={12} />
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
    <div class="flex h-7 items-center gap-2 border-y bg-muted/50 px-2 font-sans text-[11px] text-muted-foreground">
      {openedCount > 0 && (
        <ExpandButton label={copy.diff.hideLines(openedCount)} title={copy.diff.hideLinesTitle} onClick={onCollapse}>
          <FoldVertical size={12} />
        </ExpandButton>
      )}
      {isOpenable && <ExpandControls remaining={remaining} isFirst={isFirst} status={context.expandStatus} onExpand={onExpand} />}
      {!isOpenable && remaining > 0 && hiddenLines > 0 && <span class="px-1 font-medium">{copy.diff.unchangedLines(remaining)}</span>}
      <span class="px-1 font-mono text-muted-foreground/70">{`@@ -${hunk.oldStart},${hunk.oldCount} +${hunk.newStart},${hunk.newCount}`}</span>
      {section && <span class="truncate font-mono text-muted-foreground/60">{section}</span>}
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
    'relative w-11 shrink-0 select-none pr-2 text-right text-muted-foreground/70',
    isAdd && 'bg-success/15 text-success/80',
    isDel && 'bg-danger/15 text-danger/80'
  );

  return (
    <>
      <div class={cn('group flex items-stretch', isAdd && 'bg-success/10', isDel && 'bg-danger/10', isOpened && 'animate-[fade-in_0.22s_var(--ease)]')}>
        <div class={gutter}>{entry.oldLine ?? ''}</div>
        <div class={gutter}>
          {anchor && <AddCommentButton side={anchor.side} line={anchor.line} isOpen={isCommenting} onAdd={context.onAddComment} />}
          {entry.newLine ?? ''}
        </div>
        <div class="flex-1 whitespace-pre px-3">
          <span class="select-none text-muted-foreground/60">{`${linePrefix(entry.kind)} `}</span>
          <LineCode entry={entry} segments={segments} language={context.language} />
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
    return (
      <>
        <div class={cn('bg-muted/50', hasDivider && 'border-l')} />
        <div class="bg-muted/50" />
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
      <div class={cn('min-w-0 whitespace-pre-wrap break-words px-2', isAdd && 'bg-success/10', isDel && 'bg-danger/10')}>
        <LineCode entry={entry} segments={segments} language={context.language} />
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
      <div class={cn('group grid grid-cols-[2.75rem_minmax(0,1fr)_2.75rem_minmax(0,1fr)]', isOpened && 'animate-[fade-in_0.22s_var(--ease)]')}>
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
