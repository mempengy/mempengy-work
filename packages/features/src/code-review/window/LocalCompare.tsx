import { ArrowLeftRight, Folder, FolderOpen, GitBranch, GitMerge, GitPullRequest, Loader2 } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { cn, gitProviderView, pickProjectFolder, renderSurface } from '@mempengy/feature-api/renderer';
import { Alert } from '@mempengy/ui/components/ui/alert';
import { Badge } from '@mempengy/ui/components/ui/badge';
import { Button } from '@mempengy/ui/components/ui/button';
import { Card } from '@mempengy/ui/components/ui/card';
import { Kbd } from '@mempengy/ui/components/ui/kbd';
import { Collapse } from '@mempengy/ui/components/ui/motion';
import type { GitRefsResult, MatchedRemotePull } from '@mempengy/shared/features/code-review/common/types';
import { copy } from '@mempengy/shared/features/code-review/copy';
import { folderName, listCodeFolders } from './codeFolders';
import { ComboPicker, type ComboGroup } from './ComboPicker';
import { openReview } from './openReview';
import { openingReviewKey, reviewApi, reviewConfig, reviewRepoFolder } from './state';
import { useGitRefs } from './useGitRefs';

export const WORKING_TREE_REF = '__WORKING_TREE__';

function revisionGroups(refs: GitRefsResult, leading: ComboGroup[]): ComboGroup[] {
  const named = new Set(leading.flatMap((group) => group.items.map((item) => item.value)));
  const fresh = (names: string[]) => names.filter((name) => !named.has(name)).map((name) => ({ value: name, label: name }));

  return [
    ...leading,
    { heading: copy.home.branches, items: fresh(refs.branches) },
    { heading: copy.home.tags, items: fresh(refs.tags) },
    { heading: copy.home.revisions, items: fresh(['HEAD', 'HEAD~1']) }
  ].filter((group) => group.items.length > 0);
}

function defaultRefs(refs: GitRefsResult): { base: string; head: string } {
  const base = ['main', 'master'].find((name) => refs.branches.includes(name)) ?? refs.branches[0] ?? 'HEAD~1';
  if (refs.currentBranch && refs.currentBranch !== base) {
    return { base, head: refs.currentBranch };
  }

  return { base, head: refs.hasUncommitted ? WORKING_TREE_REF : 'HEAD' };
}

function RepositoryRow({ folder, folders }: { folder: string; folders: string[] }) {
  const browse = async () => {
    const picked = await pickProjectFolder();
    if (picked) {
      reviewRepoFolder.value = picked;
    }
  };

  return (
    <div className="space-y-1.5">
      <div className="text-xs font-medium text-muted-foreground">{copy.home.repository}</div>
      <div className="flex gap-2">
        <ComboPicker
          className="h-9 flex-1"
          icon={<Folder size={14} />}
          value={folder}
          selectedLabel={folder ? folderName(folder) : copy.home.selectRepo}
          groups={[{ items: folders.map((path) => ({ value: path, label: folderName(path), hint: path })) }]}
          searchPlaceholder={copy.home.searchRepos}
          emptyText={copy.home.noMatch}
          onSelect={(path) => (reviewRepoFolder.value = path)}
        />
        {renderSurface() !== 'web' && (
          <Button variant="outline" className="h-9 rounded-lg px-3.5 text-[13px]" onClick={() => void browse()}>
            <FolderOpen size={13} />
            {copy.git.browse}
          </Button>
        )}
      </div>
    </div>
  );
}

function RevisionRow({
  refs,
  baseRef,
  headRef,
  onBase,
  onHead
}: {
  refs: GitRefsResult;
  baseRef: string;
  headRef: string;
  onBase: (ref: string) => void;
  onHead: (ref: string) => void;
}) {
  const [swapCount, setSwapCount] = useState(0);
  const labelOf = (ref: string) => (ref === WORKING_TREE_REF ? copy.git.uncommitted : ref);
  const suggested: ComboGroup[] = [{ heading: copy.home.suggested, items: [{ value: WORKING_TREE_REF, label: copy.git.uncommitted }] }];

  return (
    <div className="grid grid-cols-1 items-end gap-3 sm:grid-cols-[1fr_auto_1fr]">
      <div className="space-y-1.5">
        <div className="text-xs font-medium text-muted-foreground">{copy.git.base}</div>
        <ComboPicker
          icon={<GitBranch size={14} />}
          value={baseRef}
          selectedLabel={labelOf(baseRef)}
          groups={revisionGroups(refs, [])}
          searchPlaceholder={copy.home.searchRefs}
          emptyText={copy.home.noMatch}
          onSelect={onBase}
          className="h-9 w-full"
        />
      </div>
      <Button
        variant="outline"
        size="icon"
        className="size-9 rounded-lg"
        title={copy.git.swap}
        aria-label={copy.git.swap}
        disabled={headRef === WORKING_TREE_REF}
        onClick={() => {
          setSwapCount((count) => count + 1);
          onBase(headRef);
          onHead(baseRef);
        }}
      >
        <ArrowLeftRight
          size={13}
          className={cn('transition-transform duration-200 ease-[var(--ease-spring)]')}
          style={{ transform: `rotate(${swapCount * 180}deg)` }}
        />
      </Button>
      <div className="space-y-1.5">
        <div className="text-xs font-medium text-muted-foreground">{copy.git.compare}</div>
        <ComboPicker
          icon={<GitBranch size={14} />}
          value={headRef}
          selectedLabel={labelOf(headRef)}
          groups={revisionGroups(refs, suggested)}
          searchPlaceholder={copy.home.searchRefs}
          emptyText={copy.home.noMatch}
          onSelect={onHead}
          className="h-9 w-full"
        />
      </div>
    </div>
  );
}

/** Pick a repository and two revisions, then review the difference. */
export function LocalCompare() {
  const folder = reviewRepoFolder.value;
  const { refs, error } = useGitRefs(folder);
  const [baseRef, setBaseRef] = useState('main');
  const [headRef, setHeadRef] = useState('HEAD');
  const [matchedPull, setMatchedPull] = useState<MatchedRemotePull | null>(null);
  const folders = useMemo(() => [...new Set(folder ? [folder, ...listCodeFolders()] : listCodeFolders())], [folder]);

  useEffect(() => {
    if (refs) {
      const defaults = defaultRefs(refs);
      setBaseRef(defaults.base);
      setHeadRef(defaults.head);
    }
  }, [refs]);

  useEffect(() => {
    setMatchedPull(null);
    if (!refs || !folder || !baseRef || !headRef || headRef === WORKING_TREE_REF) {
      return;
    }

    let cancelled = false;
    const timer = setTimeout(() => {
      void reviewApi
        .detectLocalPull({ repoPath: folder, baseRef, headRef })
        .then((match) => {
          if (!cancelled) {
            setMatchedPull(match);
          }
        })
        .catch(() => {
          if (!cancelled) {
            setMatchedPull(null);
          }
        });
    }, 250);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [refs, folder, baseRef, headRef]);

  const compare = (base: string, head: string) => {
    if (head === headRef && base === baseRef && matchedPull && matchedPull.matchKind !== 'branch_diverged') {
      void openReview({
        kind: 'remote',
        serverId: matchedPull.serverId,
        slug: matchedPull.slug,
        number: matchedPull.number
      });

      return;
    }

    void openReview({ kind: 'git', repoPath: folder, baseRef: base, headRef: head });
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && refs && openingReviewKey.value === null) {
        e.preventDefault();
        compare(baseRef, headRef);
      }
    };

    window.addEventListener('keydown', onKeyDown);

    return () => window.removeEventListener('keydown', onKeyDown);
    // oxlint-disable-next-line react/exhaustive-deps
  }, [refs, folder, baseRef, headRef, matchedPull]);

  return (
    <Card className="p-5">
      <RepositoryRow folder={folder} folders={folders} />

      <Collapse open={!folder && !error}>
        <p className="pt-3 text-xs text-muted-foreground">{copy.home.pickGitFolder}</p>
      </Collapse>

      <Collapse open={Boolean(folder) && !refs && !error}>
        <p className="flex items-center gap-1.5 pt-3 text-xs text-muted-foreground">
          <Loader2 size={12} className="animate-spin" />
          {copy.home.openingRepository}
        </p>
      </Collapse>

      <Collapse open={Boolean(error)}>
        <div className="pt-4">{error && <Alert>{error}</Alert>}</div>
      </Collapse>

      <Collapse open={Boolean(refs)}>
        {refs && (
          <div className="space-y-4 pt-4">
            <RevisionRow refs={refs} baseRef={baseRef} headRef={headRef} onBase={setBaseRef} onHead={setHeadRef} />

            <div className="flex items-center gap-2 border-t pt-3">
              {refs.hasUncommitted && (
                <Button variant="ghost" size="sm" onClick={() => compare('HEAD', WORKING_TREE_REF)}>
                  {copy.home.reviewUncommitted}
                </Button>
              )}
              {matchedPull && matchedPull.matchKind !== 'branch_diverged' && (
                <Badge variant={matchedPull.state === 'merged' ? 'muted' : 'success'} className="gap-1 text-[11px] font-medium">
                  {matchedPull.state === 'merged' ? <GitMerge size={11} /> : <GitPullRequest size={11} />}
                  {(() => {
                    const server = reviewConfig.value?.servers.find((entry) => entry.server.id === matchedPull.serverId)?.server;
                    const view = server ? gitProviderView(server.providerId) : undefined;
                    const prefix = view?.changeRequest ? `${view.changeRequest.short} ` : '#';

                    return copy.diff.matchedPullChip(
                      prefix,
                      matchedPull.number,
                      matchedPull.state === 'merged' ? copy.diff.remoteStateMerged : copy.diff.remoteStateOpen
                    );
                  })()}
                </Badge>
              )}
              <span className="flex-1" />
              <Button disabled={openingReviewKey.value !== null} onClick={() => compare(baseRef, headRef)}>
                {copy.git.compareButton}
                <Kbd className="border-primary-foreground/30 bg-primary-foreground/15 text-primary-foreground">⌘↵</Kbd>
              </Button>
            </div>
          </div>
        )}
      </Collapse>
    </Card>
  );
}
