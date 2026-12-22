import { useVirtualizer } from '@tanstack/react-virtual';
import { ChevronRight, Eye, FileText, Files, Folder, FolderOpen, RefreshCw, Trash2 } from 'lucide-preact';
import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { activeId, activeProject, activeThread, baseName, notice } from '@/state';
import { filesTick } from '@/agent';
import type { FileChange, FileNode } from '../../../../shared/ipc';
import { forgetTab, layoutOf, openTab } from '@/tabs';
import { cn } from '@/lib/utils';
import { api } from '@/api';
import { Button } from '../ui/button';
import { Modal } from '../ui/dialog';
import { Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from '../ui/menu';
import { ChangeList } from './ChangeList';
import { ArtifactsSection } from './ArtifactsSection';
import { changedCount, useGitState } from '../chat/GitBadge';
import { copy } from '../../../../themes/active';

const VIRTUALIZE_THRESHOLD = 100;
const FILE_ROW_HEIGHT = 34; // py-1.5 single line + 2px spacing
const errText = (e: unknown) => String((e as Error)?.message ?? e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

function deleteTitle(target: FileNode | null): string {
  if (!target) {
    return copy.pane.files.deleteAsk;
  }

  return target.dir ? copy.pane.files.deleteFolderNamed(target.name) : copy.pane.files.deleteNamed(target.name);
}

function treeHeading(project: ReturnType<typeof activeProject>): string {
  if (!project) {
    return copy.pane.files.chatFiles;
  }

  return project.extraFolders.length ? copy.pane.files.folders : (baseName(project.folderPath) ?? project.name);
}

function nodeIcon(isFolder: boolean, isOpen: boolean) {
  if (!isFolder) {
    return <FileText size={14} class="shrink-0 text-muted-foreground" />;
  }

  return isOpen ? <FolderOpen size={14} class="shrink-0 text-primary" /> : <Folder size={14} class="shrink-0 text-primary" />;
}

export function FilesTab() {
  const [tree, setTree] = useState<FileNode[]>([]);
  const [changes, setChanges] = useState<FileChange[]>([]);
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const [menu, setMenu] = useState<{ node: FileNode; x: number; y: number } | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<FileNode | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [reloadTick, setReloadTick] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const lastDelete = useRef<FileNode | null>(null); // kept so the modal title/description don't blink while closing
  const scrollRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const [scrollMargin, setScrollMargin] = useState(0);
  const id = activeId.value;
  const isCode = activeThread()?.mode === 'code';
  const git = useGitState(isCode ? id : null);
  const [repo, setRepo] = useState<FileChange[]>([]);
  const tick = filesTick.value;
  const proj = activeProject();

  const refresh = useCallback(() => setReloadTick((tick) => tick + 1), []);

  useEffect(() => {
    window.addEventListener('focus', refresh);

    return () => window.removeEventListener('focus', refresh);
  }, [refresh]);

  useEffect(() => {
    setExpanded(new Set());
    setMenu(null);
    setConfirmDelete(null);
  }, [id]);

  useEffect(() => {
    let dead = false;
    setRefreshing(true);
    const pTree = api.files.tree(id ?? undefined).then((next) => !dead && setTree(next));
    const pChanges = (id ? api.files.changes(id) : Promise.resolve([])).then((next) => !dead && setChanges(next));
    const pRepo = (id && isCode ? api.git.changes(id) : Promise.resolve([])).then(
      (next) => !dead && setRepo(next),
      () => !dead && setRepo([])
    );
    void Promise.allSettled([pTree, pChanges, pRepo]).then(() => !dead && setRefreshing(false));

    return () => void (dead = true);
    // oxlint-disable-next-line react/exhaustive-deps -- the joined string keeps the effect from re-running on a new but equal folder list
  }, [id, tick, reloadTick, proj?.id, proj?.folderPath, proj?.extraFolders.join('\n'), isCode]);

  const toggleDir = (path: string) =>
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(path)) {
        next.delete(path);
      } else {
        next.add(path);
      }

      return next;
    });
  const visibleTree = useMemo(() => {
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
  }, [tree, expanded]);
  const badge = useMemo(() => new Map([...changes, ...repo].map((change) => [change.path, change.status])), [changes, repo]);
  const virtualize = visibleTree.length > VIRTUALIZE_THRESHOLD;
  useEffect(() => {
    if (!virtualize) {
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

    const ro = new ResizeObserver(sync);
    ro.observe(scroller);

    return () => ro.disconnect();
  }, [virtualize, changes.length, repo.length, git]);
  const virtualizer = useVirtualizer({
    count: virtualize ? visibleTree.length : 0,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => FILE_ROW_HEIGHT,
    overscan: 10,
    scrollMargin
  });
  const reveal = (node: FileNode) => {
    if (!id) {
      return;
    }

    void api.files.reveal(node.path, id).catch((e) => {
      notice.value = errText(e);
    });
  };

  const remove = async (node: FileNode) => {
    if (!id || deleting) {
      return;
    }

    setDeleting(true);
    try {
      await api.files.delete(node.path, id);
      const prefix = node.path.endsWith('/') ? node.path : `${node.path}/`;
      const lay = layoutOf(id);
      for (const tab of [...lay.open, ...lay.closed]) {
        if (tab.kind === 'file' && (tab.id === node.path || (node.dir && tab.id.startsWith(prefix)))) {
          forgetTab(id, `file:${tab.id}`);
        }
      }

      setConfirmDelete(null);
      filesTick.value++;
    } catch (e) {
      notice.value = errText(e);
    } finally {
      setDeleting(false);
    }
  };

  if (confirmDelete) {
    lastDelete.current = confirmDelete;
  }

  const target = confirmDelete ?? lastDelete.current;
  const deleteVerb = target?.dir ? copy.pane.files.deleteFolder : copy.common.deleteAction;

  const renderRow = (node: FileNode) => {
    const canToggle = node.dir && node.folder !== 'missing';
    const isOpen = canToggle && expanded.has(node.path);

    return (
      <div
        key={node.path}
        class={cn('flex select-none items-center gap-1.5 rounded-md px-2 py-1.5 hover:bg-accent', (canToggle || !node.dir) && 'cursor-pointer')}
        style={{ paddingLeft: `${8 + node.depth * 16}px` }}
        title={!node.dir ? copy.common.previewTab : undefined}
        onClick={() => {
          if (node.dir) {
            if (canToggle) {
              toggleDir(node.path);
            }
          } else if (id) {
            openTab(id, { kind: 'file', id: node.path });
          }
        }}
        onContextMenu={(e) => {
          if (node.folder === 'missing') {
            return;
          }

          e.preventDefault();
          e.stopPropagation();
          setMenu({ node, x: e.clientX, y: e.clientY });
        }}
      >
        {canToggle ? (
          <ChevronRight size={12} class={cn('shrink-0 text-muted-foreground transition-transform', isOpen && 'rotate-90')} />
        ) : (
          <span class="w-3 shrink-0" aria-hidden />
        )}
        {nodeIcon(!!node.dir, isOpen)}
        <span class={cn('truncate', node.folder ? 'font-medium' : 'flex-1')} title={node.folder ? node.path : undefined}>
          {node.name}
        </span>
        {node.folder === 'main' && <span class="rounded-full border px-1.5 text-[10px] text-muted-foreground">{copy.dialogs.project.main}</span>}
        {node.folder === 'missing' && <span class="text-[11px] text-warning">{copy.pane.files.missingFolder}</span>}
        {node.folder && <span class="flex-1" />}
        {badge.has(node.path) && (
          <span class={cn('font-mono text-[11px]', badge.get(node.path) === 'A' ? 'text-success' : 'text-warning')}>{badge.get(node.path)}</span>
        )}
      </div>
    );
  };

  return (
    <div ref={scrollRef} class="scroll-y h-full p-3">
      <ArtifactsSection />
      {isCode && git && (
        <ChangeList
          title={copy.pane.files.uncommitted(git.detached ? copy.pane.changes.detached : (git.branch ?? copy.pane.changes.thisBranch))}
          changes={repo}
          empty={changedCount(git) ? copy.pane.changes.onlyBinary : copy.pane.files.clean}
        />
      )}
      {changes.length > 0 && <ChangeList title={copy.pane.files.changedHere} changes={changes} />}
      <div class="flex items-center justify-between px-2 pb-1">
        <span class="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">{treeHeading(proj)}</span>
        <Button variant="ghost" size="icon-xs" title={copy.pane.files.reload} aria-label={copy.pane.files.reload} onClick={refresh}>
          <RefreshCw size={12} class={cn(refreshing && 'animate-spin')} />
        </Button>
      </div>
      {tree.length === 0 && (
        <div class="enter-soft flex flex-col items-center gap-1 px-6 py-12 text-center">
          <Files size={20} class="mb-1 text-muted-foreground/60" />
          <div class="text-[13px] font-medium">{copy.pane.files.none}</div>
          <div class="text-xs text-muted-foreground">{copy.pane.files.noneDetail(proj ? copy.pane.files.project : copy.pane.files.chat)}</div>
        </div>
      )}
      {virtualize ? (
        <div ref={listRef} class="relative w-full" style={{ height: `${virtualizer.getTotalSize()}px` }}>
          {virtualizer.getVirtualItems().map((vRow) => {
            const node = visibleTree[vRow.index];

            return (
              <div
                key={node.path}
                data-index={vRow.index}
                ref={virtualizer.measureElement}
                class="absolute inset-x-0 top-0"
                style={{ transform: `translateY(${vRow.start - scrollMargin}px)` }}
              >
                {renderRow(node)}
              </div>
            );
          })}
        </div>
      ) : (
        <div class="space-y-0.5">{visibleTree.map(renderRow)}</div>
      )}
      <Menu open={menu !== null} onOpenChange={(isOpen) => !isOpen && setMenu(null)}>
        <MenuTrigger asChild>
          <span aria-hidden style={{ position: 'fixed', left: menu?.x ?? 0, top: menu?.y ?? 0, width: 1, height: 1, pointerEvents: 'none' }} />
        </MenuTrigger>
        <MenuContent class="min-w-44" side="bottom" onOpenAutoFocus={(e) => e.preventDefault()}>
          {menu && !menu.node.dir && (
            <MenuItem onSelect={() => id && openTab(id, { kind: 'file', id: menu.node.path })}>
              <Eye size={14} />
              {copy.common.previewTab}
            </MenuItem>
          )}
          <MenuItem onSelect={() => menu && reveal(menu.node)}>
            <FolderOpen size={14} />
            {copy.editor.file.showInFinder}
          </MenuItem>
          {menu && !menu.node.folder && (
            <>
              <MenuSeparator />
              <MenuItem class="text-danger focus:text-danger" onSelect={() => setConfirmDelete(menu.node)}>
                <Trash2 size={14} />
                {copy.common.deleteAction}
              </MenuItem>
            </>
          )}
        </MenuContent>
      </Menu>
      <Modal
        open={confirmDelete !== null}
        onOpenChange={(isOpen) => !isOpen && !deleting && setConfirmDelete(null)}
        title={deleteTitle(target)}
        description={target?.dir ? copy.pane.files.deleteFolderDetail : copy.pane.files.deleteDetail}
      >
        <div class="flex justify-end gap-2">
          <Button variant="ghost" disabled={deleting} onClick={() => setConfirmDelete(null)}>
            {copy.common.cancel}
          </Button>
          <Button variant="danger" disabled={deleting} onClick={() => confirmDelete && void remove(confirmDelete)}>
            {deleting ? copy.common.deleting : deleteVerb}
          </Button>
        </div>
      </Modal>
    </div>
  );
}
