import { useVirtualizer } from '@tanstack/react-virtual';
import { ChevronRight, FileText, Files, Folder, FolderOpen } from 'lucide-react';
import type { RefObject } from 'react';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { FileNode } from '@mempengy/shared/ipc';
import { openTab } from '@/tabs';
import { cn } from '@/lib/utils';
import { copy } from '@mempengy/themes/active';

/** The folder tree of the files tab. */

const VIRTUALIZE_THRESHOLD = 100;
const FILE_ROW_HEIGHT = 34; // py-1.5 single line + 2px spacing

export interface RowMenu {
  node: FileNode;
  x: number;
  y: number;
}

function nodeIcon(isFolder: boolean, isOpen: boolean) {
  if (!isFolder) {
    return <FileText size={14} className="shrink-0 text-muted-foreground" />;
  }

  return isOpen ? <FolderOpen size={14} className="shrink-0 text-primary" /> : <Folder size={14} className="shrink-0 text-primary" />;
}

interface FileRowProps {
  node: FileNode;
  isOpen: boolean;
  change: string | undefined;
  onOpen: () => void;
  onMenu: (menu: RowMenu) => void;
}

function FileRow({ node, isOpen, change, onOpen, onMenu }: FileRowProps) {
  const canToggle = node.dir && node.folder !== 'missing';

  return (
    <div
      className={cn('flex select-none items-center gap-1.5 rounded-md px-2 py-1.5 hover:bg-accent', (canToggle || !node.dir) && 'cursor-pointer')}
      style={{ paddingLeft: `${8 + node.depth * 16}px` }}
      title={!node.dir ? copy.common.previewTab : undefined}
      onClick={onOpen}
      onContextMenu={(e) => {
        if (node.folder === 'missing') {
          return;
        }

        e.preventDefault();
        e.stopPropagation();
        onMenu({ node, x: e.clientX, y: e.clientY });
      }}
    >
      {canToggle ? (
        <ChevronRight size={12} className={cn('shrink-0 text-muted-foreground transition-transform', isOpen && 'rotate-90')} />
      ) : (
        <span className="w-3 shrink-0" aria-hidden />
      )}
      {nodeIcon(!!node.dir, isOpen)}
      <span className={cn('truncate', node.folder ? 'font-medium' : 'flex-1')} title={node.folder ? node.path : undefined}>
        {node.name}
      </span>
      {node.folder === 'main' && <span className="rounded-full border px-1.5 text-[10px] text-muted-foreground">{copy.dialogs.project.main}</span>}
      {node.folder === 'missing' && <span className="text-[11px] text-warning">{copy.pane.files.missingFolder}</span>}
      {node.folder && <span className="flex-1" />}
      {change && <span className={cn('font-mono text-[11px]', change === 'A' ? 'text-success' : 'text-warning')}>{change}</span>}
    </div>
  );
}

/** The rows of the tree that no closed folder hides. */
function visibleNodes(tree: FileNode[], expanded: Set<string>): FileNode[] {
  const out: FileNode[] = [];
  let hideDepth: number | null = null;
  for (const file of tree) {
    if (hideDepth !== null) {
      if (file.depth > hideDepth) {
        continue;
      }

      hideDepth = null;
    }

    out.push(file);
    if (file.dir && !expanded.has(file.path)) {
      hideDepth = file.depth;
    }
  }

  return out;
}

/** How far down the pane the list starts; `layout` changes when what sits above it does. */
function useScrollMargin(isVirtual: boolean, scrollRef: RefObject<HTMLDivElement | null>, listRef: RefObject<HTMLDivElement | null>, layout: string) {
  const [scrollMargin, setScrollMargin] = useState(0);
  useEffect(() => {
    if (!isVirtual) {
      return;
    }

    const sync = () => {
      if (listRef.current) {
        setScrollMargin(listRef.current.offsetTop);
      }
    };

    sync();
    const scroller = scrollRef.current;
    if (!scroller) {
      return;
    }

    const observer = new ResizeObserver(sync);
    observer.observe(scroller);

    return () => observer.disconnect();
  }, [isVirtual, layout, scrollRef, listRef]);

  return scrollMargin;
}

interface FileTreeProps {
  tree: FileNode[];
  expanded: Set<string>;
  onToggle: (path: string) => void;
  badges: Map<string, string>;
  threadId: string | null;
  onMenu: (menu: RowMenu) => void;
  scrollRef: RefObject<HTMLDivElement | null>;
  /** Changes when the content above the list does. */
  layout: string;
}

export function FileTree({ tree, expanded, onToggle, badges, threadId, onMenu, scrollRef, layout }: FileTreeProps) {
  const listRef = useRef<HTMLDivElement>(null);
  const visibleTree = useMemo(() => visibleNodes(tree, expanded), [tree, expanded]);
  const isVirtual = visibleTree.length > VIRTUALIZE_THRESHOLD;
  const scrollMargin = useScrollMargin(isVirtual, scrollRef, listRef, layout);
  const virtualizer = useVirtualizer({
    count: isVirtual ? visibleTree.length : 0,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => FILE_ROW_HEIGHT,
    overscan: 10,
    scrollMargin
  });

  const renderRow = (node: FileNode) => {
    const canToggle = node.dir && node.folder !== 'missing';

    return (
      <FileRow
        key={node.path}
        node={node}
        isOpen={canToggle && expanded.has(node.path)}
        change={badges.get(node.path)}
        onOpen={() => {
          if (node.dir) {
            if (canToggle) {
              onToggle(node.path);
            }
          } else if (threadId) {
            openTab(threadId, { kind: 'workspaceFile', id: node.path });
          }
        }}
        onMenu={onMenu}
      />
    );
  };

  if (!isVirtual) {
    return <div className="space-y-0.5">{visibleTree.map(renderRow)}</div>;
  }

  return (
    <div ref={listRef} className="relative w-full" style={{ height: `${virtualizer.getTotalSize()}px` }}>
      {virtualizer.getVirtualItems().map((row) => {
        const node = visibleTree[row.index];

        return (
          <div
            key={node.path}
            data-index={row.index}
            ref={virtualizer.measureElement}
            className="absolute inset-x-0 top-0"
            style={{ transform: `translateY(${row.start - scrollMargin}px)` }}
          >
            {renderRow(node)}
          </div>
        );
      })}
    </div>
  );
}

export function NoFiles({ detail }: { detail: string }) {
  return (
    <div className="enter-soft flex flex-col items-center gap-1 px-6 py-12 text-center">
      <Files size={20} className="mb-1 text-muted-foreground/60" />
      <div className="text-[13px] font-medium">{copy.pane.files.none}</div>
      <div className="text-xs text-muted-foreground">{detail}</div>
    </div>
  );
}
