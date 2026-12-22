import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { ProjectInfo, ThreadRow, WorkspaceInfo } from '../../../../shared/ipc';
import { activeId } from '@/state';
import { cn } from '@/lib/utils';
import { TaskRow } from './TaskRow';
import { copy } from '../../../../themes/active';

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

function renderNode(thread: ThreadRow, depth: number, visited: Set<string>, context: TreeContext): preact.JSX.Element {
  if (visited.has(thread.id)) {
    return <></>;
  }

  const { projects, workspaces, wsIds, byId, children } = context;
  const nextVisited = new Set(visited);
  nextVisited.add(thread.id);
  const kids = children.get(thread.id) ?? [];
  const parentTitle = thread.parentId ? byId.get(thread.parentId)?.title : undefined;

  return (
    <div key={thread.id} class="space-y-0.5">
      <TaskRow t={thread} projects={projects} workspaces={workspaces} wsIds={wsIds} depth={depth} parentTitle={parentTitle} />
      {kids.length > 0 && (
        <div class="ml-3 space-y-0.5 border-l border-border/70 pl-2.5">{kids.map((child) => renderNode(child, depth + 1, nextVisited, context))}</div>
      )}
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
    <div class="flex min-h-7 w-full items-center gap-1">
      {hasMore && (
        <button
          type="button"
          onClick={onMore}
          class="flex min-h-7 flex-1 items-center rounded-md px-2.5 py-1 text-left text-xs text-muted-foreground transition-colors hover:bg-accent/60 hover:text-foreground"
        >
          {copy.sidebar.list.showMore(moreCount)}
        </button>
      )}
      {isExpanded && (
        <button
          type="button"
          onClick={onLess}
          class={cn(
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

  const visibleRoots = roots.slice(0, visibleLimit);
  const remainingRoots = roots.slice(visibleLimit);
  const hasMore = remainingRoots.length > 0;
  const isExpanded = visibleLimit > limit && roots.length > limit;
  const nextBatchCount = hasMore ? collectSubtreeIds(remainingRoots.slice(0, PROJECT_CHATS_BATCH_SIZE), children).size : 0;

  const context = { projects, workspaces, wsIds, byId, children };

  return (
    <>
      {visibleRoots.map((root) => renderNode(root, 0, new Set(), context))}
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
