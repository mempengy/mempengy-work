import { currentPlace, hasRepositoryProjects, ipcErrorMessage, notice } from '@mempengy/feature-api/renderer';
import type { RemotePullItem, ReviewSessionSummary } from '@mempengy/shared/features/code-review/common/types';
import { folderName } from './codeFolders';
import { friendlyGitError } from './gitErrors';
import { activeReview, openingReviewKey, reviewApi, reviewLoading, reviewRepoFolder } from './state';

/** A change request in the inbox or server panel, with where it came from. */
export interface InboxItem extends RemotePullItem {
  serverId: string;
  providerId: string;
  serverLabel: string;
}

export type OpenTarget =
  | { kind: 'url'; url: string }
  | { kind: 'git'; repoPath: string; baseRef: string; headRef: string }
  | { kind: 'remote'; serverId: string; slug: string; number: number };

export function keyOfTarget(target: OpenTarget): string {
  switch (target.kind) {
    case 'url':
      return `url:${target.url}`;
    case 'git':
      return `git:${target.repoPath}:${target.baseRef}..${target.headRef}`;
    default:
      return `remote:${target.serverId}:${target.slug}#${target.number}`;
  }
}

export function targetForItem(item: InboxItem): OpenTarget {
  return { kind: 'remote', serverId: item.serverId, slug: item.repoSlug, number: item.number };
}

/** The target that reopens a saved review, or null when the session lacks what it takes. */
export function targetForSession(session: ReviewSessionSummary): OpenTarget | null {
  if (session.source === 'git') {
    return session.repoPath ? { kind: 'git', repoPath: session.repoPath, baseRef: session.baseRef, headRef: session.headRef } : null;
  }

  const number = Number(session.externalId);
  if (!session.hostId || !session.repoSlug || !Number.isInteger(number)) {
    return null;
  }

  return { kind: 'remote', serverId: session.hostId, slug: session.repoSlug, number };
}

async function load(target: OpenTarget, localRepoPath: string | null) {
  switch (target.kind) {
    case 'url':
      return reviewApi.openUrl({ url: target.url, localRepoPath });
    case 'git':
      return reviewApi.loadGitDiff({ repoPath: target.repoPath, baseRef: target.baseRef, headRef: target.headRef });
    default:
      return reviewApi.loadChangeRequest({ serverId: target.serverId, slug: target.slug, number: target.number, localRepoPath });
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
