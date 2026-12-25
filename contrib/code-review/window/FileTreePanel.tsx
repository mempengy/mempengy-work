import { Check, ChevronDown, ChevronRight, Folder, Search } from 'lucide-preact';
import { useMemo, useState } from 'preact/hooks';
import { cn } from '../../../src/feature-api/renderer';
import { Badge } from '@/components/ui/badge';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import type { CommentThread, DiffFile, PrivateNote } from '../common/types';
import { copy } from '../copy';
import { STATUS_DOT } from './diffCardHelpers';
import { buildFileTree, type FileTreeNode } from './fileTree';

export type SidePanelTab = 'files' | 'findings' | 'threads';

interface TreeContext {
  viewedPaths: ReadonlySet<string>;
  activeFilePath: string | null;
  checkingFilePath: string | null;
  collapsedFolders: ReadonlySet<string>;
  threads: CommentThread[];
  findings: PrivateNote[];
  onToggleFolder: (path: string) => void;
  onSelectFile: (path: string, line?: number) => void;
}

export function Kbd({ children }: { children: string }) {
  return <kbd class="rounded border border-b-2 bg-background px-1 font-mono text-[10px] leading-4 text-muted-foreground">{children}</kbd>;
}

function FileRow({ file, name, depth, context }: { file: DiffFile; name: string; depth: number; context: TreeContext }) {
  const commentCount = context.threads.filter((thread) => thread.filePath === file.path && !thread.isResolved).length;
  const findingCount = context.findings.filter((note) => note.filePath === file.path).length;
  const isViewed = context.viewedPaths.has(file.path);
  const isActive = context.activeFilePath === file.path;

  return (
    <button
      type="button"
      onClick={() => context.onSelectFile(file.path)}
      title={file.path}
      class={cn(
        'flex w-full items-center gap-1.5 rounded-md py-1 pr-2 text-left text-xs transition-colors hover:bg-accent/60',
        isActive && 'bg-accent font-medium',
        isViewed && !isActive && 'text-muted-foreground'
      )}
      style={{ paddingLeft: `${depth * 12 + 6}px` }}
    >
      <span class={cn('ml-[5px] size-1.5 shrink-0 rounded-full', STATUS_DOT[file.status], context.checkingFilePath === file.path && 'animate-pulse')} />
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
        {isCollapsed ? <ChevronRight size={13} class="shrink-0" /> : <ChevronDown size={13} class="shrink-0" />}
        <Folder size={13} class="shrink-0" />
        <span class="truncate" title={node.label}>
          {node.label}
        </span>
        {isCollapsed && <span class="ml-auto shrink-0 text-[11px] text-muted-foreground/70">{node.fileCount}</span>}
      </button>
      {!isCollapsed &&
        node.children.map((child) => (
          <TreeNodeRow key={child.kind === 'file' ? child.file.path : child.path} node={child} depth={depth + 1} context={context} />
        ))}
    </div>
  );
}

function FindingsList({ findings, onSelectFinding }: { findings: PrivateNote[]; onSelectFinding: (note: PrivateNote) => void }) {
  if (findings.length === 0) {
    return <div class="px-3 py-6 text-center text-xs text-muted-foreground">{copy.diff.noFindings}</div>;
  }

  return (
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
          <span class="truncate font-mono text-[11px] text-muted-foreground">{`${note.filePath}:${note.line}`}</span>
        </button>
      ))}
    </div>
  );
}

function ThreadsList({ threads, onSelectFile }: { threads: CommentThread[]; onSelectFile: (path: string, line?: number) => void }) {
  if (threads.length === 0) {
    return <div class="px-3 py-6 text-center text-xs text-muted-foreground">{copy.diff.noThreads}</div>;
  }

  return (
    <div class="space-y-0.5">
      {threads.map((thread) => (
        <button
          key={thread.id}
          type="button"
          onClick={() => onSelectFile(thread.filePath, thread.lineStart)}
          class="flex w-full flex-col gap-0.5 rounded-md px-2 py-1.5 text-left transition-colors hover:bg-accent/60"
        >
          <span class="truncate text-xs">{thread.comments[0]?.body ?? ''}</span>
          <span class="truncate font-mono text-[11px] text-muted-foreground">{`${thread.filePath}:${thread.lineStart}`}</span>
        </button>
      ))}
    </div>
  );
}

function ViewedFooter({ viewedCount, totalCount }: { viewedCount: number; totalCount: number }) {
  const percent = totalCount === 0 ? 0 : Math.round((viewedCount / totalCount) * 100);

  return (
    <div class="shrink-0 space-y-2 border-t p-3">
      <div class="flex items-center justify-between text-[11px]">
        <span class="text-muted-foreground">{copy.diff.viewedProgress}</span>
        <span class="font-medium">{`${viewedCount} / ${totalCount}`}</span>
      </div>
      <div class="h-1 overflow-hidden rounded-full bg-secondary">
        <div class="h-full rounded-full bg-foreground transition-all duration-300" style={{ width: `${percent}%` }} />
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
      <TabsList class="h-8 w-full">
        <TabsTrigger value="files" class="h-6 flex-1 px-2 text-xs">
          {copy.diff.tabFiles}
          <span class="text-muted-foreground">{fileCount}</span>
        </TabsTrigger>
        <TabsTrigger value="findings" class="h-6 flex-1 px-2 text-xs">
          {copy.diff.tabFindings}
          {findingCount > 0 && (
            <Badge variant="danger" shape="count">
              {findingCount}
            </Badge>
          )}
        </TabsTrigger>
        <TabsTrigger value="threads" class="h-6 flex-1 px-2 text-xs">
          {copy.diff.tabThreads}
          {threadCount > 0 && (
            <Badge variant="muted" shape="count">
              {threadCount}
            </Badge>
          )}
        </TabsTrigger>
      </TabsList>
    </Tabs>
  );
}

export function FileTreePanel({
  files,
  viewedPaths,
  activeFilePath,
  threads,
  findings,
  checkingFilePath,
  onSelectFile,
  onSelectFinding
}: {
  files: DiffFile[];
  viewedPaths: ReadonlySet<string>;
  activeFilePath: string | null;
  threads: CommentThread[];
  findings: PrivateNote[];
  checkingFilePath: string | null;
  onSelectFile: (path: string, line?: number) => void;
  onSelectFinding: (note: PrivateNote) => void;
}) {
  const [tab, setTab] = useState<SidePanelTab>('files');
  const [query, setQuery] = useState('');
  const [collapsedFolders, setCollapsedFolders] = useState<ReadonlySet<string>>(new Set());

  const tree = useMemo(() => {
    const needle = query.trim().toLowerCase();

    return buildFileTree(needle ? files.filter((file) => file.path.toLowerCase().includes(needle)) : files);
  }, [files, query]);
  const openThreads = threads.filter((thread) => !thread.isResolved);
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

  const context: TreeContext = { viewedPaths, activeFilePath, checkingFilePath, collapsedFolders, threads, findings, onToggleFolder, onSelectFile };

  return (
    <aside class="hidden w-64 shrink-0 flex-col border-r bg-sidebar/60 lg:flex">
      <div class="shrink-0 space-y-2 p-2.5">
        <PanelTabs tab={tab} onChange={setTab} fileCount={files.length} findingCount={findings.length} threadCount={openThreads.length} />
        {tab === 'files' && (
          <label class="flex h-7 items-center gap-1.5 rounded-md border bg-background px-2 text-xs text-muted-foreground focus-within:border-foreground/30">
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
        {tab === 'files' && tree.map((node) => <TreeNodeRow key={node.kind === 'file' ? node.file.path : node.path} node={node} depth={0} context={context} />)}
        {tab === 'findings' && <FindingsList findings={findings} onSelectFinding={onSelectFinding} />}
        {tab === 'threads' && <ThreadsList threads={openThreads} onSelectFile={onSelectFile} />}
      </div>

      <ViewedFooter viewedCount={viewedCount} totalCount={files.length} />
    </aside>
  );
}
