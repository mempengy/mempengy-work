import { useVirtualizer } from '@tanstack/react-virtual';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ProjectInfo, ThreadRow, WorkspaceInfo } from '@mempengy/shared/ipc';
import { activeId } from '@/state';
import { cn } from '@/lib/utils';
import { TaskRow } from './TaskRow';
import { copy } from '@mempengy/themes/active';

const MAX_VISIBLE_PROJECT_CHATS = 5;
const PROJECT_CHATS_BATCH_SIZE = 10;

function collectSubtreeIds(roots: ThreadRow[], children: Map<string, ThreadRow[]>): Set<string> {
  const ids = new Set<string>();
  const stack = [...roots];
  while (stack.length > 0) {
    const cur = stack.pop()!;
    if (ids.has(cur.id)) {
      continue;
    }

    ids.add(cur.id);
    const kids = children.get(cur.id);
    if (kids) {
      stack.push(...kids);
    }
  }

  return ids;
}

function findRootIndex(roots: ThreadRow[], children: Map<string, ThreadRow[]>, targetId: string): number {
  for (let i = 0; i < roots.length; i++) {
    if (collectSubtreeIds([roots[i]], children).has(targetId)) {
      return i;
    }
  }

  return -1;
}

function buildForest(list: ThreadRow[], allThreads: ThreadRow[]) {
  const inList = new Set(list.map((thread) => thread.id));
  const byId = new Map(allThreads.map((thread) => [thread.id, thread]));
  const children = new Map<string, ThreadRow[]>();
  const roots: ThreadRow[] = [];

  for (const thread of list) {
    if (thread.parentId && inList.has(thread.parentId)) {
      const siblings = children.get(thread.parentId) ?? [];
      siblings.push(thread);
      children.set(thread.parentId, siblings);
    } else {
      roots.push(thread);
    }
  }

  return { byId, children, roots };
}

interface TreeContext {
  projects: ProjectInfo[];
  workspaces: WorkspaceInfo[];
  wsIds: Set<string>;
  byId: Map<string, ThreadRow>;
  children: Map<string, ThreadRow[]>;
}

interface Branch {
  thread: ThreadRow;
  depth: number;
}

/** Preserve fork order while allowing long subtrees to be virtualized row by row. */
function flatten(roots: ThreadRow[], children: Map<string, ThreadRow[]>) {
  const pending = roots.map((thread) => ({ thread, depth: 0 })).reverse();
  const rows: Branch[] = [];
  while (pending.length) {
    const row = pending.pop()!;
    rows.push(row);
    const kids = children.get(row.thread.id) ?? [];
    for (let i = kids.length - 1; i >= 0; i--) {
      pending.push({ thread: kids[i], depth: row.depth + 1 });
    }
  }

  return rows;
}

function branchRow({ thread, depth }: Branch, { projects, workspaces, wsIds, byId }: TreeContext) {
  return (
    <div key={thread.id} style={{ paddingLeft: depth * 20 }}>
      <TaskRow
        t={thread}
        projects={projects}
        workspaces={workspaces}
        wsIds={wsIds}
        depth={depth}
        parentTitle={thread.parentId ? byId.get(thread.parentId)?.title : undefined}
      />
    </div>
  );
}

function VirtualTree({ rows, context }: { rows: Branch[]; context: TreeContext }) {
  const list = useRef<HTMLDivElement>(null);
  const [margin, setMargin] = useState(0);
  const scroller = () => list.current?.closest('nav') ?? null;
  useLayoutEffect(() => {
    const nav = scroller();
    const element = list.current;
    if (!nav || !element) {
      return;
    }

    const sync = () => setMargin(element.getBoundingClientRect().top - nav.getBoundingClientRect().top + nav.scrollTop);
    sync();
    const observer = new ResizeObserver(sync);
    for (const section of nav.children) {
      observer.observe(section);
    }

    return () => observer.disconnect();
  }, [rows]);
  const virtual = useVirtualizer({
    count: rows.length,
    getScrollElement: scroller,
    getItemKey: (index) => rows[index].thread.id,
    estimateSize: () => 32,
    gap: 2,
    scrollMargin: margin,
    overscan: 6
  });
  const selected = activeId.value;
  const selectedIndex = rows.findIndex(({ thread }) => thread.id === selected);
  useEffect(() => {
    if (selectedIndex >= 0) {
      virtual.scrollToIndex(selectedIndex, { align: 'auto' });
    }
  }, [selected, selectedIndex, margin, virtual]);

  return (
    <div ref={list} className="relative" style={{ height: virtual.getTotalSize() }}>
      {virtual.getVirtualItems().map((item) => (
        <div
          key={rows[item.index].thread.id}
          data-index={item.index}
          ref={virtual.measureElement}
          className="absolute inset-x-0 top-0"
          style={{ transform: `translateY(${item.start - margin}px)` }}
        >
          {branchRow(rows[item.index], context)}
        </div>
      ))}
    </div>
  );
}

interface ShowMoreRowProps {
  /** How many chats the next batch adds; null when all are showing. */
  moreCount: number | null;
  isExpanded: boolean;
  onMore: () => void;
  onLess: () => void;
}

function ShowMoreRow({ moreCount, isExpanded, onMore, onLess }: ShowMoreRowProps) {
  const hasMore = moreCount !== null;

  return (
    <div className="flex min-h-7 w-full items-center gap-1">
      {hasMore && (
        <button
          type="button"
          onClick={onMore}
          className="flex min-h-7 flex-1 items-center rounded-md px-2.5 py-1 text-left text-xs text-muted-foreground transition-colors hover:bg-accent/60 hover:text-foreground"
        >
          {copy.sidebar.list.showMore(moreCount)}
        </button>
      )}
      {isExpanded && (
        <button
          type="button"
          onClick={onLess}
          className={cn(
            'flex min-h-7 items-center rounded-md px-2.5 py-1 text-left text-xs text-muted-foreground transition-colors hover:bg-accent/60 hover:text-foreground',
            !hasMore && 'flex-1'
          )}
        >
          {copy.sidebar.list.showLess}
        </button>
      )}
    </div>
  );
}

interface TaskTreeProps {
  list: ThreadRow[];
  projects: ProjectInfo[];
  workspaces: WorkspaceInfo[];
  wsIds: Set<string>;
  allThreads: ThreadRow[];
  limit?: number;
}

/** Render a group of threads with forks nested under their parent (when the parent is in the same list). */
export function TaskTree({ list, projects, workspaces, wsIds, allThreads, limit = MAX_VISIBLE_PROJECT_CHATS }: TaskTreeProps) {
  const [visibleLimit, setVisibleLimit] = useState(limit);
  const { byId, children, roots } = useMemo(() => buildForest(list, allThreads), [list, allThreads]);

  const treeRef = useRef({ roots, children });
  treeRef.current = { roots, children };
  const curActiveId = activeId.value;
  useEffect(() => {
    if (!curActiveId) {
      return;
    }

    const idx = findRootIndex(treeRef.current.roots, treeRef.current.children, curActiveId);
    if (idx >= 0) {
      setVisibleLimit((limit) => (idx >= limit ? idx + 1 : limit));
    }
  }, [curActiveId]);

  const visible = useMemo(() => flatten(roots.slice(0, visibleLimit), children), [roots, children, visibleLimit]);
  const remainingRoots = roots.slice(visibleLimit);
  const hasMore = remainingRoots.length > 0;
  const isExpanded = visibleLimit > limit && roots.length > limit;
  const nextBatchCount = hasMore ? collectSubtreeIds(remainingRoots.slice(0, PROJECT_CHATS_BATCH_SIZE), children).size : 0;

  const context = { projects, workspaces, wsIds, byId, children };

  return (
    <>
      {visible.length > 60 ? <VirtualTree rows={visible} context={context} /> : visible.map((row) => branchRow(row, context))}
      {(hasMore || isExpanded) && (
        <ShowMoreRow
          moreCount={hasMore ? nextBatchCount : null}
          isExpanded={isExpanded}
          onMore={() => setVisibleLimit((limit) => limit + PROJECT_CHATS_BATCH_SIZE)}
          onLess={() => setVisibleLimit(limit)}
        />
      )}
    </>
  );
}
