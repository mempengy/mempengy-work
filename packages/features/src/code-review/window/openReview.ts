import { currentPlace, hasRepositoryProjects, ipcErrorMessage, notice } from '@mempengy/feature-api/renderer';
import type { RemotePullItem, ReviewSessionSummary } from '@mempengy/shared/features/code-review/common/types';
import { folderName } from './codeFolders';
import { friendlyGitError } from './gitErrors';
import { activeReview, openingReviewKey, reviewApi, reviewLoading, reviewRepoFolder } from './state';

/** A pull or merge request in the inbox, with where it came from. */
export interface InboxItem extends RemotePullItem {
  source: 'github' | 'gitlab';
  serverId?: string;
}

export type OpenTarget =
  | { kind: 'url'; url: string }
  | { kind: 'git'; repoPath: string; baseRef: string; headRef: string }
  | { kind: 'github'; slug: string; number: number }
  | { kind: 'gitlab'; serverId: string; projectPath: string; iid: number };

export function keyOfTarget(target: OpenTarget): string {
  switch (target.kind) {
    case 'url':
      return `url:${target.url}`;
    case 'git':
      return `git:${target.repoPath}:${target.baseRef}..${target.headRef}`;
    case 'github':
      return `gh:${target.slug}#${target.number}`;
    default:
      return `gl:${target.serverId}:${target.projectPath}!${target.iid}`;
  }
}

export function targetForItem(item: InboxItem): OpenTarget {
  if (item.source === 'github') {
    return { kind: 'github', slug: item.repoSlug, number: item.number };
  }

  return { kind: 'gitlab', serverId: item.serverId ?? 'gitlab.com', projectPath: item.repoSlug, iid: item.number };
}

/** The target that reopens a saved review, or null when the session lacks what it takes. */
export function targetForSession(session: ReviewSessionSummary): OpenTarget | null {
  if (session.source === 'git') {
    return session.repoPath ? { kind: 'git', repoPath: session.repoPath, baseRef: session.baseRef, headRef: session.headRef } : null;
  }

  const number = Number(session.externalId);
  if (!session.repoSlug || !Number.isInteger(number)) {
    return null;
  }

  if (session.source === 'github') {
    return { kind: 'github', slug: session.repoSlug, number };
  }

  return { kind: 'gitlab', serverId: session.hostId ?? 'gitlab.com', projectPath: session.repoSlug, iid: number };
}

async function load(target: OpenTarget, localRepoPath: string | null) {
  switch (target.kind) {
    case 'url':
      return reviewApi.openUrl({ url: target.url, localRepoPath });
    case 'git':
      return reviewApi.loadGitDiff({ repoPath: target.repoPath, baseRef: target.baseRef, headRef: target.headRef });
    case 'github': {
      const [owner, repo] = target.slug.split('/');

      return reviewApi.loadGitHubPr({ owner, repo, number: target.number, localRepoPath });
    }

    default:
      return reviewApi.loadGitLabMr({ serverId: target.serverId, projectPath: target.projectPath, iid: target.iid, localRepoPath });
  }
}

/** Opens a review and shows it. One at a time: a second click while one is loading does nothing. */
export async function openReview(target: OpenTarget): Promise<void> {
  if (openingReviewKey.value !== null) {
    return;
  }

  openingReviewKey.value = keyOfTarget(target);
  reviewLoading.value = true;
  try {
    const localRepoPath = hasRepositoryProjects(currentPlace.value) ? null : reviewRepoFolder.value || null;
    activeReview.value = await load(target, localRepoPath);
  } catch (e) {
    notice.value = target.kind === 'git' ? friendlyGitError(ipcErrorMessage(e), folderName(target.repoPath)) : ipcErrorMessage(e);
  } finally {
    reviewLoading.value = false;
    openingReviewKey.value = null;
  }
}
