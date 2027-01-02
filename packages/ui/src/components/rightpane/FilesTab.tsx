import { placeOf } from '../../state/library';
import { RefreshCw, Upload } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { notice, sourceName, sourceOf } from '@/state';
import { filesTick } from '@/agent';
import type { FileChange, FileNode } from '@mempengy/shared/ipc';
import { cn } from '@/lib/utils';
import { api } from '@/api';
import { Button } from '../ui/button';
import { ChangeList } from './ChangeList';
import { ArtifactsSection } from './ArtifactsSection';
import { changedCount, useGitState } from '../chat/GitBadge';
import { copy } from '@mempengy/themes/active';
import { FileTree, NoFiles, type RowMenu } from './files-tree';
import { DeleteFileDialog, FileMenu } from './file-actions';
import { usePaneProject, usePaneThread, usePaneThreadId } from '@/pane-context';
import { renderSurface } from '../../surface';

function treeHeading(project: ReturnType<typeof usePaneProject>): string {
  if (!project) {
    return copy.pane.files.chatFiles;
  }

  return project.extraFolders.length ? copy.pane.files.folders : (sourceName(project) ?? project.name);
}

/** The chat's folder tree, what this chat changed, and in a code chat what is uncommitted. Reloads on focus and after the agent writes. */
function useFiles(threadId: string | null, isCode: boolean) {
  const [tree, setTree] = useState<FileNode[]>([]);
  const [changes, setChanges] = useState<FileChange[]>([]);
  const [repo, setRepo] = useState<FileChange[]>([]);
  const [reloadTick, setReloadTick] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const tick = filesTick.value;
  const project = usePaneProject();

  const refresh = useCallback(() => setReloadTick((current) => current + 1), []);

  useEffect(() => {
    window.addEventListener('focus', refresh);

    return () => window.removeEventListener('focus', refresh);
  }, [refresh]);

  useEffect(() => {
    let dead = false;
    setRefreshing(true);
    const pTree = api.files.tree(threadId ?? undefined).then((next) => !dead && setTree(next));
    const pChanges = (threadId ? api.files.changes(threadId) : Promise.resolve([])).then((next) => !dead && setChanges(next));
    const pRepo = (threadId && isCode ? api.git.changes(threadId) : Promise.resolve([])).then(
      (next) => !dead && setRepo(next),
      () => !dead && setRepo([])
    );
    void Promise.allSettled([pTree, pChanges, pRepo]).then(() => !dead && setRefreshing(false));

    return () => void (dead = true);
    // oxlint-disable-next-line react/exhaustive-deps -- the joined string keeps the effect from re-running on a new but equal folder list
  }, [threadId, tick, reloadTick, project?.id, sourceOf(project), project?.extraFolders.join('\n'), isCode]);

  return { tree, changes, repo, refreshing, refresh };
}

/** Which folders are open; a change of chat closes them. */
function useExpandedFolders(threadId: string | null) {
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  useEffect(() => setExpanded(new Set()), [threadId]);
  const toggle = (path: string) =>
    setExpanded((previous) => {
      const next = new Set(previous);
      if (next.has(path)) {
        next.delete(path);
      } else {
        next.add(path);
      }

      return next;
    });

  return { expanded, toggle };
}

export function FilesTab() {
  const id = usePaneThreadId();
  const isCode = usePaneThread()?.mode === 'code';
  const git = useGitState(isCode ? id : null);
  const proj = usePaneProject();
  const { tree, changes, repo, refreshing, refresh } = useFiles(id, isCode);
  const { expanded, toggle } = useExpandedFolders(id);
  const [menu, setMenu] = useState<RowMenu | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<FileNode | null>(null);
  const [dropActive, setDropActive] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const isWeb = renderSurface() === 'web' || !!placeOf(id);

  const uploadFiles = async (fileList: FileList | null) => {
    if (!fileList?.length) {
      return;
    }

    try {
      for (const file of Array.from(fileList)) {
        const bytes = new Uint8Array(await file.arrayBuffer());
        await api.files.upload(file.name, bytes, id ?? undefined);
      }

      refresh();
    } catch (error) {
      notice.value = error instanceof Error ? error.message : String(error);
    }
  };

  useEffect(() => {
    setMenu(null);
    setConfirmDelete(null);
  }, [id]);
  const badges = useMemo(() => new Map([...changes, ...repo].map((change) => [change.path, change.status])), [changes, repo]);

  return (
    <div
      ref={scrollRef}
      className={cn('scroll-y h-full p-3', dropActive && 'ring-2 ring-inset ring-primary/50')}
      onDragOver={(event) => {
        if (!isWeb) {
          return;
        }

        event.preventDefault();
        setDropActive(true);
      }}
      onDragLeave={() => setDropActive(false)}
      onDrop={(event) => {
        if (!isWeb) {
          return;
        }

        event.preventDefault();
        setDropActive(false);
        void uploadFiles(event.dataTransfer?.files ?? null);
      }}
    >
      <ArtifactsSection />
      {isCode && git && (
        <ChangeList
          title={copy.pane.files.uncommitted(git.detached ? copy.pane.changes.detached : (git.branch ?? copy.pane.changes.thisBranch))}
          changes={repo}
          empty={changedCount(git) ? copy.pane.changes.onlyBinary : copy.pane.files.clean}
        />
      )}
      {changes.length > 0 && <ChangeList title={copy.pane.files.changedHere} changes={changes} />}
      <div className="flex items-center justify-between px-2 pb-1">
        <span className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">{treeHeading(proj)}</span>
        <div className="flex items-center gap-0.5">
          {isWeb && (
            <>
              <input
                ref={fileInputRef}
                type="file"
                multiple
                className="hidden"
                onChange={(event) => {
                  const input = event.currentTarget as HTMLInputElement;
                  void uploadFiles(input.files);
                  input.value = '';
                }}
              />
              <Button
                variant="ghost"
                size="icon-xs"
                title={copy.pane.files.upload}
                aria-label={copy.pane.files.upload}
                onClick={() => fileInputRef.current?.click()}
              >
                <Upload size={12} />
              </Button>
            </>
          )}
          <Button variant="ghost" size="icon-xs" title={copy.pane.files.reload} aria-label={copy.pane.files.reload} onClick={refresh}>
            <RefreshCw size={12} className={cn(refreshing && 'animate-spin')} />
          </Button>
        </div>
      </div>
      {tree.length === 0 && <NoFiles detail={copy.pane.files.noneDetail(proj ? copy.pane.files.project : copy.pane.files.chat)} />}
      <FileTree
        tree={tree}
        expanded={expanded}
        onToggle={toggle}
        badges={badges}
        threadId={id}
        onMenu={setMenu}
        scrollRef={scrollRef}
        layout={`${changes.length}:${repo.length}:${git ? changedCount(git) : ''}`}
      />
      <FileMenu menu={menu} threadId={id} onClose={() => setMenu(null)} onDelete={setConfirmDelete} />
      <DeleteFileDialog node={confirmDelete} threadId={id} onClose={() => setConfirmDelete(null)} />
    </div>
  );
}
