import hljs from 'highlight.js/lib/common';
import { ChevronDown, ChevronRight, Plus } from 'lucide-preact';
import { useMemo, useState } from 'preact/hooks';
import { cn } from '../../../src/feature-api/renderer';
import type { CommentThread, DiffFile, DiffLayout, DiffLine, DiffSide, PrivateNote, ReviewSource } from '../common/types';
import { copy } from '../copy';
import { CommentThreadCard, PendingDraftCard, StandaloneNoteCard } from './CommentThreadCard';
import { openPendingDraftBox, pendingDraftBoxes } from './state';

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

function statusBadge(status: DiffFile['status']): { letter: string; cls: string } {
  if (status === 'added') {
    return { letter: 'A', cls: 'bg-success/15 text-success' };
  }

  if (status === 'deleted') {
    return { letter: 'D', cls: 'bg-danger/15 text-danger' };
  }

  if (status === 'renamed') {
    return { letter: 'R', cls: 'bg-primary/15 text-primary' };
  }

  return { letter: 'M', cls: 'bg-warning/20 text-warning' };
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
  const language = useMemo(() => languageFor(file.path), [file.path]);
  const badge = statusBadge(file.status);
  const fileDrafts = pendingDraftBoxes.value.filter((box) => box.filePath === file.path);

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

  return (
    <article id={`file-${file.path}`} class="overflow-hidden rounded-xl border bg-card shadow-card">
      {/* File Header */}
      <div class="flex flex-wrap items-center justify-between gap-2 border-b bg-muted/40 px-3 py-2 text-xs">
        <button type="button" onClick={() => setIsCollapsed((prev) => !prev)} class="flex min-w-0 items-center gap-2 text-left">
          {isCollapsed ? <ChevronRight size={14} class="shrink-0 text-muted-foreground" /> : <ChevronDown size={14} class="shrink-0 text-muted-foreground" />}
          <span class={cn('rounded px-1.5 py-0.5 font-mono text-[11px] font-semibold', badge.cls)}>{badge.letter}</span>
          <span class="truncate font-mono font-semibold">{file.oldPath ? `${file.oldPath} → ${file.path}` : file.path}</span>
          <span class="shrink-0 font-mono text-success">{`+${file.additions}`}</span>
          <span class="shrink-0 font-mono text-danger">{`-${file.deletions}`}</span>
        </button>

        <label class="flex cursor-pointer items-center gap-1.5 text-muted-foreground hover:text-foreground">
          <input
            type="checkbox"
            checked={isViewed}
            onChange={(e) => {
              const checked = (e.target as HTMLInputElement).checked;
              onToggleViewed(checked);
              if (checked) {
                setIsCollapsed(true);
              }
            }}
            class="accent-primary"
          />
          <span>{copy.diff.viewed}</span>
        </label>
      </div>

      {/* Diff Body */}
      {!isCollapsed && (
        <div class="overflow-x-auto font-mono text-xs leading-6">
          {file.isBinary ? (
            <div class="px-4 py-6 text-center font-sans text-xs text-muted-foreground">{copy.diff.binaryFile}</div>
          ) : (
            file.hunks.map((hunk, hunkIdx) => (
              <div key={`${hunk.header}-${hunkIdx}`}>
                <div class="border-b bg-primary/5 px-3 py-1 text-muted-foreground">{hunk.header}</div>
                {hunk.lines.map((entry, lineIdx) => {
                  const side: DiffSide = entry.kind === 'del' ? 'old' : 'new';
                  const targetLine = side === 'old' ? entry.oldLine : entry.newLine;
                  const html = highlight(entry.content);
                  const rowCls = entry.kind === 'add' ? 'bg-success/10' : entry.kind === 'del' ? 'bg-danger/10' : '';
                  const gutterCls =
                    entry.kind === 'add' ? 'bg-success/15 text-success' : entry.kind === 'del' ? 'bg-danger/15 text-danger' : 'text-muted-foreground';
                  const prefix = entry.kind === 'add' ? '+' : entry.kind === 'del' ? '-' : ' ';

                  return (
                    <div key={`${hunkIdx}-${lineIdx}`}>
                      {layout === 'unified' ? (
                        <div class={cn('group flex items-stretch border-b border-border/30', rowCls)}>
                          <div class={cn('w-10 shrink-0 select-none pr-2 text-right', gutterCls)}>{entry.oldLine ?? ''}</div>
                          <div class={cn('w-10 shrink-0 select-none border-r border-border/60 pr-2 text-right', gutterCls)}>{entry.newLine ?? ''}</div>
                          <div class="relative flex-1 whitespace-pre px-3">
                            {targetLine !== null && (
                              <button
                                type="button"
                                title={copy.diff.addLineComment}
                                onClick={() => openLineDraft(side, targetLine)}
                                class="absolute -left-2.5 top-0.5 z-10 grid size-5 place-items-center rounded bg-primary text-primary-foreground opacity-0 shadow transition-opacity group-hover:opacity-100"
                              >
                                <Plus size={12} />
                              </button>
                            )}
                            <span class="select-none opacity-60">{`${prefix} `}</span>
                            {html ? <span dangerouslySetInnerHTML={{ __html: html }} /> : <span>{entry.content}</span>}
                          </div>
                        </div>
                      ) : (
                        <div class="group grid grid-cols-2 border-b border-border/30">
                          <div class={cn('flex border-r', entry.kind === 'del' && 'bg-danger/10')}>
                            <span class="w-10 shrink-0 select-none pr-2 text-right text-muted-foreground">{entry.oldLine ?? ''}</span>
                            <span class="flex-1 whitespace-pre px-2">
                              {entry.kind !== 'add' ? html ? <span dangerouslySetInnerHTML={{ __html: html }} /> : entry.content : ''}
                            </span>
                          </div>
                          <div class={cn('relative flex', entry.kind === 'add' && 'bg-success/10')}>
                            <span class="w-10 shrink-0 select-none pr-2 text-right text-muted-foreground">{entry.newLine ?? ''}</span>
                            {targetLine !== null && (
                              <button
                                type="button"
                                title={copy.diff.addLineComment}
                                onClick={() => openLineDraft(side, targetLine)}
                                class="absolute left-7 top-0.5 z-10 grid size-5 place-items-center rounded bg-primary text-primary-foreground opacity-0 shadow transition-opacity group-hover:opacity-100"
                              >
                                <Plus size={12} />
                              </button>
                            )}
                            <span class="flex-1 whitespace-pre px-2">
                              {entry.kind !== 'del' ? html ? <span dangerouslySetInnerHTML={{ __html: html }} /> : entry.content : ''}
                            </span>
                          </div>
                        </div>
                      )}
                      {renderLineAttachments(entry)}
                    </div>
                  );
                })}
              </div>
            ))
          )}
        </div>
      )}
    </article>
  );
}
