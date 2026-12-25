import { Check, ChevronDown, Folder, Search } from 'lucide-preact';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { cn, Mark } from '../../../src/feature-api/renderer';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Modal } from '@/components/ui/dialog';
import { Kbd } from '@/components/ui/kbd';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import type { CommentThread, DiffFile, PrivateNote } from '../common/types';
import { copy } from '../copy';
import { STATUS_DOT } from './diffCardHelpers';
import { buildFileTree, type FileTreeNode } from './fileTree';
import { activeFilePath, liveProgress } from './state';

export type SidePanelTab = 'files' | 'findings' | 'threads';

interface FileCounts {
  comments: number;
  findings: number;
}

interface TreeContext {
  viewedPaths: ReadonlySet<string>;
  activeFilePath: string | null;
  checkingFilePath: string | null;
  collapsedFolders: ReadonlySet<string>;
  countsByPath: Map<string, FileCounts>;
  onToggleFolder: (path: string) => void;
  onSelectFile: (path: string, line?: number) => void;
}

const MIN_TREE_WIDTH = 268;
const MAX_TREE_WIDTH = 420;
const DEFAULT_TREE_WIDTH = 280;

function FileRow({ file, name, depth, context }: { file: DiffFile; name: string; depth: number; context: TreeContext }) {
  const commentCount = context.countsByPath.get(file.path)?.comments ?? 0;
  const findingCount = context.countsByPath.get(file.path)?.findings ?? 0;
  const isViewed = context.viewedPaths.has(file.path);
  const isActive = context.activeFilePath === file.path;

  return (
    <button
      type="button"
      onClick={() => context.onSelectFile(file.path)}
      title={file.path}
      class={cn(
        'relative flex w-full items-center gap-1.5 rounded-md py-1 pr-2 text-left text-xs transition-[background-color,color] duration-150 hover:bg-accent/60',
        isActive && 'bg-accent font-medium text-foreground',
        isViewed && !isActive && 'text-muted-foreground'
      )}
      style={{ paddingLeft: `${depth * 12 + 8}px` }}
    >
      <span
        aria-hidden="true"
        class={cn('absolute left-0 top-1.5 bottom-1.5 w-[2px] rounded-full bg-primary transition-opacity duration-200', isActive ? 'opacity-100' : 'opacity-0')}
      />
      <span class={cn('ml-[3px] size-1.5 shrink-0 rounded-full', STATUS_DOT[file.status], context.checkingFilePath === file.path && 'animate-pulse')} />
      <span class="min-w-0 flex-1 truncate">{name}</span>
      {findingCount > 0 && (
        <Badge variant="danger" shape="count">
          {findingCount}
        </Badge>
      )}
      {commentCount > 0 && (
        <Badge variant="muted" shape="count">
          {commentCount}
        </Badge>
      )}
      {isViewed && <Check size={12} class="shrink-0 text-success" />}
    </button>
  );
}

function TreeNodeRow({ node, depth, context }: { node: FileTreeNode; depth: number; context: TreeContext }) {
  if (node.kind === 'file') {
    return <FileRow file={node.file} name={node.name} depth={depth} context={context} />;
  }

  const isCollapsed = context.collapsedFolders.has(node.path);

  return (
    <div>
      <button
        type="button"
        onClick={() => context.onToggleFolder(node.path)}
        class="flex w-full items-center gap-1.5 rounded-md py-1 pr-2 text-left text-xs text-muted-foreground transition-colors hover:bg-accent/60"
        style={{ paddingLeft: `${depth * 12 + 6}px` }}
      >
        <ChevronDown size={13} class={cn('shrink-0 transition-transform duration-150 ease-[var(--ease)]', isCollapsed && '-rotate-90')} />
        <Folder size={13} class="shrink-0" />
        <span class="truncate" title={node.label}>
          {node.label}
        </span>
        {isCollapsed && <span class="ml-auto shrink-0 text-[11px] tabular-nums text-muted-foreground/70">{node.fileCount}</span>}
      </button>
      {!isCollapsed &&
        node.children.map((child) => (
          <TreeNodeRow key={child.kind === 'file' ? child.file.path : child.path} node={child} depth={depth + 1} context={context} />
        ))}
    </div>
  );
}

function FindingsList({
  findings,
  onSelectFinding,
  onDismissAll
}: {
  findings: PrivateNote[];
  onSelectFinding: (note: PrivateNote) => void;
  onDismissAll: () => void;
}) {
  const [isConfirmOpen, setIsConfirmOpen] = useState(false);

  return (
    <>
      {findings.length === 0 ? (
        <div class="px-3 py-6 text-center text-xs text-muted-foreground">{copy.diff.noFindings}</div>
      ) : (
        <div class="enter-soft space-y-1">
          <div class="flex items-center justify-between px-2 pb-0.5">
            <span class="text-[11px] font-medium tabular-nums text-muted-foreground">{copy.thread.findingsCount(findings.length)}</span>
            <Button variant="ghost" size="xs" class="text-muted-foreground hover:text-danger" onClick={() => setIsConfirmOpen(true)}>
              {copy.thread.dismissAll}
            </Button>
          </div>
          <div class="space-y-0.5">
            {findings.map((note) => (
              <button
                key={note.id}
                type="button"
                onClick={() => onSelectFinding(note)}
                class="flex w-full flex-col gap-0.5 rounded-md px-2 py-1.5 text-left transition-colors hover:bg-accent/60"
              >
                <span class="flex items-center gap-1.5">
                  <Badge variant={note.severity === 'bug' ? 'danger' : 'warning'}>{note.severity === 'bug' ? copy.thread.bug : copy.thread.idea}</Badge>
                  <span class="truncate text-xs font-medium">{note.shortTitle ?? note.body}</span>
                </span>
                <span class="truncate text-[11px] tabular-nums text-muted-foreground">{`${note.filePath}:${note.line}`}</span>
              </button>
            ))}
          </div>
        </div>
      )}
      <Modal
        open={isConfirmOpen}
        onOpenChange={setIsConfirmOpen}
        title={copy.thread.dismissAllTitle}
        description={copy.thread.dismissAllBody(findings.length)}
        class="w-[400px]"
        footer={
          <>
            <span class="flex-1" />
            <Button variant="outline" onClick={() => setIsConfirmOpen(false)}>
              {copy.thread.cancel}
            </Button>
            <Button
              variant="danger"
              onClick={() => {
                setIsConfirmOpen(false);
                onDismissAll();
              }}
            >
              {copy.thread.dismissAll}
            </Button>
          </>
        }
      >
        <div class="text-xs text-muted-foreground">{copy.thread.dismissAllHint}</div>
      </Modal>
    </>
  );
}

function ThreadsList({ threads, onSelectThread }: { threads: CommentThread[]; onSelectThread: (thread: CommentThread) => void }) {
  if (threads.length === 0) {
    return <div class="px-3 py-6 text-center text-xs text-muted-foreground">{copy.diff.noThreads}</div>;
  }

  return (
    <div class="enter-soft space-y-0.5">
      {threads.map((thread) => (
        <button
          key={thread.id}
          type="button"
          onClick={() => onSelectThread(thread)}
          class="flex w-full flex-col gap-0.5 rounded-md px-2 py-1.5 text-left transition-colors hover:bg-accent/60"
        >
          <span class="truncate text-xs">{thread.comments[0]?.body ?? ''}</span>
          <span class="truncate text-[11px] tabular-nums text-muted-foreground">{`${thread.filePath}:${thread.lineStart}`}</span>
        </button>
      ))}
    </div>
  );
}

function ViewedFooter({ viewedCount, totalCount }: { viewedCount: number; totalCount: number }) {
  const percent = totalCount === 0 ? 0 : Math.round((viewedCount / totalCount) * 100);
  const isComplete = totalCount > 0 && viewedCount === totalCount;
  const [hasCelebrated, setHasCelebrated] = useState(false);

  useEffect(() => {
    if (isComplete && !hasCelebrated) {
      setHasCelebrated(true);
    } else if (!isComplete && hasCelebrated) {
      setHasCelebrated(false);
    }
  }, [isComplete, hasCelebrated]);

  return (
    <div class="shrink-0 space-y-2 border-t p-3">
      <div class="flex items-center justify-between text-[11px]">
        {isComplete ? (
          <span class="flex items-center gap-1.5 font-medium text-success">
            <Mark size={14} hop={hasCelebrated} blink={false} />
            {copy.diff.allFilesViewed(totalCount)}
          </span>
        ) : (
          <span class="text-muted-foreground">{copy.diff.viewedProgress}</span>
        )}
        <span class={cn('font-medium tabular-nums transition-colors duration-300', isComplete && 'text-success')}>{`${viewedCount} / ${totalCount}`}</span>
      </div>
      <div class="h-1 overflow-hidden rounded-full bg-secondary">
        <div
          class={cn('h-full rounded-full transition-[width,background-color] duration-300 ease-[var(--ease)]', isComplete ? 'bg-success' : 'bg-foreground')}
          style={{ width: `${percent}%` }}
        />
      </div>
      <div class="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-[11px] text-muted-foreground">
        <Kbd>J</Kbd>
        <Kbd>K</Kbd>
        <span>{copy.diff.nextFile}</span>
        <Kbd>N</Kbd>
        <span>{copy.diff.nextFinding}</span>
        <Kbd>V</Kbd>
        <span>{copy.diff.markViewed}</span>
      </div>
    </div>
  );
}

function PanelTabs({
  tab,
  onChange,
  fileCount,
  findingCount,
  threadCount
}: {
  tab: SidePanelTab;
  onChange: (tab: SidePanelTab) => void;
  fileCount: number;
  findingCount: number;
  threadCount: number;
}) {
  return (
    <Tabs value={tab} onValueChange={(next) => onChange(next as SidePanelTab)}>
      <TabsList class="h-9 w-full p-1">
        <TabsTrigger value="files" class="h-full min-w-0 flex-1 gap-1.5 px-2 py-0 text-xs">
          {copy.diff.tabFiles}
          <span class="tabular-nums text-muted-foreground">{fileCount}</span>
        </TabsTrigger>
        <TabsTrigger value="findings" class="h-full min-w-0 flex-1 gap-1.5 px-2 py-0 text-xs">
          {copy.diff.tabFindings}
          {findingCount > 0 && (
            <Badge variant="danger" shape="count" class="leading-none">
              {findingCount}
            </Badge>
          )}
        </TabsTrigger>
        <TabsTrigger value="threads" class="h-full min-w-0 flex-1 gap-1.5 px-2 py-0 text-xs">
          {copy.diff.tabThreads}
          {threadCount > 0 && (
            <Badge variant="muted" shape="count" class="leading-none">
              {threadCount}
            </Badge>
          )}
        </TabsTrigger>
      </TabsList>
    </Tabs>
  );
}

/** How many open comments and findings each file has, counted once instead of by every row. */
function useFileCounts(openThreads: CommentThread[], findings: PrivateNote[]): Map<string, FileCounts> {
  return useMemo(() => {
    const counts = new Map<string, FileCounts>();
    const countsFor = (path: string) => counts.get(path) ?? counts.set(path, { comments: 0, findings: 0 }).get(path)!;
    for (const thread of openThreads) {
      countsFor(thread.filePath).comments += 1;
    }

    for (const note of findings) {
      countsFor(note.filePath).findings += 1;
    }

    return counts;
  }, [openThreads, findings]);
}

export function FileTreePanel({
  files,
  viewedPaths,
  threads,
  findings,
  isOpen,
  onSelectFile,
  onSelectFinding,
  onSelectThread,
  onDismissAllFindings
}: {
  files: DiffFile[];
  viewedPaths: ReadonlySet<string>;
  threads: CommentThread[];
  findings: PrivateNote[];
  isOpen: boolean;
  onSelectFile: (path: string, line?: number) => void;
  onSelectFinding: (note: PrivateNote) => void;
  onSelectThread: (thread: CommentThread) => void;
  onDismissAllFindings: () => void;
}) {
  const [tab, setTab] = useState<SidePanelTab>('files');
  const [query, setQuery] = useState('');
  const [width, setWidth] = useState(DEFAULT_TREE_WIDTH);
  const [isResizing, setIsResizing] = useState(false);
  const [collapsedFolders, setCollapsedFolders] = useState<ReadonlySet<string>>(new Set());
  const dragStartRef = useRef<{ x: number; width: number } | null>(null);

  const tree = useMemo(() => {
    const needle = query.trim().toLowerCase();

    return buildFileTree(needle ? files.filter((file) => file.path.toLowerCase().includes(needle)) : files);
  }, [files, query]);
  const openThreads = useMemo(() => threads.filter((thread) => !thread.isResolved), [threads]);
  const countsByPath = useFileCounts(openThreads, findings);
  const viewedCount = files.filter((file) => viewedPaths.has(file.path)).length;

  const onToggleFolder = (path: string) => {
    setCollapsedFolders((previous) => {
      const next = new Set(previous);
      if (next.has(path)) {
        next.delete(path);
      } else {
        next.add(path);
      }

      return next;
    });
  };

  const startResize = (e: PointerEvent) => {
    e.preventDefault();
    dragStartRef.current = { x: e.clientX, width };
    setIsResizing(true);
    const onMove = (moveEvent: PointerEvent) => {
      if (!dragStartRef.current) {
        return;
      }

      const nextWidth = Math.min(MAX_TREE_WIDTH, Math.max(MIN_TREE_WIDTH, dragStartRef.current.width + (moveEvent.clientX - dragStartRef.current.x)));
      setWidth(nextWidth);
    };
    const onUp = () => {
      dragStartRef.current = null;
      setIsResizing(false);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const context: TreeContext = {
    viewedPaths,
    activeFilePath: activeFilePath.value,
    checkingFilePath: liveProgress.value?.currentFile ?? null,
    collapsedFolders,
    countsByPath,
    onToggleFolder,
    onSelectFile
  };

  return (
    <aside
      class={cn(
        'relative hidden shrink-0 flex-col overflow-hidden bg-sidebar/60 lg:flex',
        isOpen ? 'border-r opacity-100' : 'border-r-0 opacity-0 pointer-events-none',
        !isResizing && 'transition-[width,opacity] duration-200 ease-[var(--ease)]'
      )}
      style={{ width: isOpen ? `${width}px` : '0px' }}
      aria-hidden={!isOpen}
    >
      <div class="flex h-full min-h-0 flex-col" style={{ width: `${width}px` }}>
        <div class="shrink-0 space-y-2 p-2.5">
          <PanelTabs tab={tab} onChange={setTab} fileCount={files.length} findingCount={findings.length} threadCount={openThreads.length} />
          {tab === 'files' && (
            <label class="flex h-7 items-center gap-1.5 rounded-md border bg-background px-2 text-xs text-muted-foreground transition-colors focus-within:border-foreground/30">
              <Search size={12} class="shrink-0" />
              <input
                type="text"
                value={query}
                onInput={(e) => setQuery((e.target as HTMLInputElement).value)}
                placeholder={copy.diff.filterFiles}
                class="min-w-0 flex-1 bg-transparent text-foreground focus:outline-none"
              />
            </label>
          )}
        </div>

        <div class="scroll-y min-h-0 flex-1 px-1.5 pb-2">
          {tab === 'files' && tree.length === 0 && <div class="px-3 py-6 text-center text-xs text-muted-foreground">{copy.diff.noFileMatch}</div>}
          {tab === 'files' &&
            tree.map((node) => <TreeNodeRow key={node.kind === 'file' ? node.file.path : node.path} node={node} depth={0} context={context} />)}
          {tab === 'findings' && <FindingsList findings={findings} onSelectFinding={onSelectFinding} onDismissAll={onDismissAllFindings} />}
          {tab === 'threads' && <ThreadsList threads={openThreads} onSelectThread={onSelectThread} />}
        </div>

        <ViewedFooter viewedCount={viewedCount} totalCount={files.length} />
      </div>

      {isOpen && (
        <div
          role="separator"
          aria-orientation="vertical"
          onPointerDown={startResize}
          class={cn('absolute inset-y-0 right-0 z-10 w-1.5 cursor-col-resize transition-colors hover:bg-primary/30', isResizing && 'bg-primary/40')}
        />
      )}
    </aside>
  );
}
