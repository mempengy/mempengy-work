import { GitBranch, GitPullRequest, MessageSquare } from 'lucide-preact';
import { Badge } from '@/components/ui/badge';
import type { ReviewSessionSummary, ReviewSource } from '../common/types';
import { copy } from '../copy';
import { keyOfTarget, openReview, targetForSession } from './openReview';
import { formatRelativeTime } from './relativeTime';
import { openingReviewKey, reviewApi } from './state';
import { useAsyncList } from './useAsyncList';

function placeOf(session: ReviewSessionSummary): string {
  if (session.repoSlug) {
    return session.repoSlug;
  }

  const folders = (session.repoPath ?? '').split('/').filter(Boolean);

  return folders[folders.length - 1] ?? '';
}

function RecentCard({ session }: { session: ReviewSessionSummary }) {
  const target = targetForSession(session);
  const Icon = session.source === 'git' ? GitBranch : GitPullRequest;
  const isOpening = target !== null && openingReviewKey.value === keyOfTarget(target);

  return (
    <button
      type="button"
      disabled={target === null || openingReviewKey.value !== null}
      onClick={() => target && void openReview(target)}
      class="flex flex-col gap-2 rounded-xl border bg-card p-3 text-left shadow-card transition-colors hover:bg-accent/40 disabled:cursor-default disabled:opacity-60"
      aria-busy={isOpening}
    >
      <div class="flex items-center gap-1.5">
        <Icon size={13} class="shrink-0 text-muted-foreground" />
        <span class={session.source === 'git' ? 'truncate font-mono text-xs font-semibold' : 'truncate text-xs font-semibold'}>{session.title}</span>
      </div>
      <div class="truncate text-[11.5px] text-muted-foreground">{placeOf(session)}</div>
      <div class="mt-auto flex items-center gap-1.5 text-[11.5px] text-muted-foreground">
        {session.viewedFiles.length > 0 && <span>{copy.home.viewedCount(session.viewedFiles.length)}</span>}
        <span class="flex-1" />
        {session.openCommentCount ? (
          <Badge variant="muted" shape="pill">
            <MessageSquare size={11} class="mr-1" />
            {session.openCommentCount}
          </Badge>
        ) : null}
        <span>{formatRelativeTime(session.updatedAt)}</span>
      </div>
    </button>
  );
}

/** The reviews you already started, newest first, one click from where you stopped. */
export function RecentReviews({ source }: { source?: ReviewSource }) {
  const { items } = useAsyncList(async () => (await reviewApi.listRecentSessions(source)) ?? [], [source]);
  if (items.length === 0) {
    return null;
  }

  return (
    <section class="space-y-2">
      <h2 class="text-xs font-semibold text-muted-foreground">{copy.home.recentTitle}</h2>
      <div class="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
        {items.slice(0, 6).map((session) => (
          <RecentCard key={session.id} session={session} />
        ))}
      </div>
    </section>
  );
}
