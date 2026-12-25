import { UnfoldVertical, Plus } from 'lucide-preact';
import { Fragment } from 'preact';
import { cn } from '../../../src/feature-api/renderer';
import type { DiffLayout, DiffLine, DiffSide, PrivateNote, ReviewSource } from '../common/types';
import { copy } from '../copy';
import { linePrefix } from './diffCardHelpers';
import type { PreparedHunk, SplitRow, WordSegments } from './diffRows';
import { highlightText } from './highlightCache';
import { anchorOf, lineKey, type AttachmentIndex } from './lineAttachments';
import { LineAttachmentCards } from './LineAttachmentCards';

export interface DiffBodyContext {
  sessionId: string;
  source: ReviewSource;
  layout: DiffLayout;
  language: string | undefined;
  attachments: AttachmentIndex;
  privateNotes: PrivateNote[];
  showPrivateNotes: boolean;
  onAddComment: (side: DiffSide, line: number) => void;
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

function AddCommentButton({ side, line, onAdd }: { side: DiffSide; line: number; onAdd: (side: DiffSide, line: number) => void }) {
  return (
    <button
      type="button"
      title={copy.diff.addLineComment}
      onClick={() => onAdd(side, line)}
      class="absolute left-0.5 top-0.5 z-10 grid size-5 place-items-center rounded bg-primary text-primary-foreground opacity-0 shadow-card transition-opacity focus-visible:opacity-100 group-hover:opacity-100"
    >
      <Plus size={12} />
    </button>
  );
}

function HunkSeparator({ prepared }: { prepared: PreparedHunk }) {
  const { hunk, hiddenLines, section } = prepared;

  return (
    <div class="flex h-7 items-center gap-3 border-y bg-muted/50 px-3 font-sans text-[11px] text-muted-foreground">
      {hiddenLines > 0 && (
        <span class="inline-flex items-center gap-1 font-medium">
          <UnfoldVertical size={12} />
          {copy.diff.unchangedLines(hiddenLines)}
        </span>
      )}
      <span class="font-mono text-muted-foreground/70">{`@@ -${hunk.oldStart},${hunk.oldCount} +${hunk.newStart},${hunk.newCount}`}</span>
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
      source={context.source}
      attachments={attachments}
      privateNotes={context.privateNotes}
      showPrivateNotes={context.showPrivateNotes}
    />
  );
}

function UnifiedLine({ entry, segments, context }: { entry: DiffLine; segments: WordSegments | undefined; context: DiffBodyContext }) {
  const anchor = anchorOf(entry);
  const isAdd = entry.kind === 'add';
  const isDel = entry.kind === 'del';
  const gutter = cn(
    'relative w-11 shrink-0 select-none pr-2 text-right text-muted-foreground/70',
    isAdd && 'bg-success/15 text-success/80',
    isDel && 'bg-danger/15 text-danger/80'
  );

  return (
    <>
      <div class={cn('group flex items-stretch', isAdd && 'bg-success/10', isDel && 'bg-danger/10')}>
        <div class={gutter}>{entry.oldLine ?? ''}</div>
        <div class={gutter}>
          {anchor && <AddCommentButton side={anchor.side} line={anchor.line} onAdd={context.onAddComment} />}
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
        {canComment && <AddCommentButton side={tone} line={lineNumber} onAdd={context.onAddComment} />}
        {lineNumber ?? ''}
      </div>
      <div class={cn('min-w-0 whitespace-pre-wrap break-words px-2', isAdd && 'bg-success/10', isDel && 'bg-danger/10')}>
        <LineCode entry={entry} segments={segments} language={context.language} />
      </div>
    </>
  );
}

function SplitRowView({ row, segmentsByLine, context }: { row: SplitRow; segmentsByLine: Map<DiffLine, WordSegments>; context: DiffBodyContext }) {
  return (
    <>
      <div class="group grid grid-cols-[2.75rem_minmax(0,1fr)_2.75rem_minmax(0,1fr)]">
        <SplitCell entry={row.left} tone="old" segments={row.left ? segmentsByLine.get(row.left) : undefined} hasDivider={false} context={context} />
        <SplitCell entry={row.right} tone="new" segments={row.right ? segmentsByLine.get(row.right) : undefined} hasDivider context={context} />
      </div>
      {row.left && <Attachments entry={row.left} context={context} />}
      {row.right && row.right !== row.left && <Attachments entry={row.right} context={context} />}
    </>
  );
}

/** The hunks of a file, as unified lines or split rows. Everything it shows was worked out beforehand. */
export function DiffBody({ hunks, context }: { hunks: PreparedHunk[]; context: DiffBodyContext }) {
  return (
    <>
      {hunks.map((prepared, hunkIndex) => (
        <Fragment key={`${prepared.hunk.header}-${hunkIndex}`}>
          <HunkSeparator prepared={prepared} />
          {context.layout === 'unified'
            ? prepared.hunk.lines.map((entry, lineIndex) => (
                <UnifiedLine key={lineIndex} entry={entry} segments={prepared.segmentsByLine.get(entry)} context={context} />
              ))
            : prepared.rows.map((row, rowIndex) => <SplitRowView key={rowIndex} row={row} segmentsByLine={prepared.segmentsByLine} context={context} />)}
        </Fragment>
      ))}
    </>
  );
}
