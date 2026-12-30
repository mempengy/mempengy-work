import { folderName } from './codeFolders';
import { GitBranch, GitPullRequest, MessageSquare } from 'lucide-react';
import { cn, Waiting } from '@mempengy/feature-api/renderer';
import { Badge } from '@mempengy/ui/components/ui/badge';
import { cardClass } from '@mempengy/ui/components/ui/card';
import type { ReviewSessionSummary, ReviewSource } from '@mempengy/shared/features/code-review/common/types';
import { copy } from '@mempengy/shared/features/code-review/copy';
import { keyOfTarget, openReview, targetForSession } from './openReview';
import { formatRelativeTime } from './relativeTime';
import { openingReviewKey, reviewApi } from './state';
import { useAsyncList } from './useAsyncList';

function placeOf(session: ReviewSessionSummary): string {
  if (session.repoSlug) {
    return session.repoSlug;
  }

  return folderName(session.repoPath ?? '');
}

function RecentCard({ session }: { session: ReviewSessionSummary }) {
  const target = targetForSession(session);
  const Icon = session.source === 'git' ? GitBranch : GitPullRequest;
  const activeKey = openingReviewKey.value;
  const isOpening = target !== null && activeKey === keyOfTarget(target);
  const isOtherOpening = activeKey !== null && !isOpening;

  return (
    <button
      type="button"
      disabled={target === null || activeKey !== null}
      onClick={() => target && void openReview(target)}
      className={cn(
        cardClass(true),
        'flex flex-col gap-2 p-3 text-left disabled:cursor-default',
        isOpening && 'border-primary/40 bg-accent/30 opacity-100',
        isOtherOpening && 'opacity-50'
      )}
      aria-busy={isOpening}
    >
      <div className="flex items-center gap-1.5">
        {isOpening ? <Waiting size={14} /> : <Icon size={13} className="shrink-0 text-muted-foreground" />}
        <span className="truncate text-[13px] font-semibold">{session.title}</span>
      </div>
      <div className="truncate text-xs text-muted-foreground">{placeOf(session)}</div>
      <div className="mt-auto flex items-center gap-1.5 pt-0.5 text-xs tabular-nums text-muted-foreground">
        {session.viewedFiles.length > 0 && <span>{copy.home.viewedCount(session.viewedFiles.length)}</span>}
        <span className="flex-1" />
        {session.openCommentCount ? (
          <Badge variant="muted" shape="pill">
            <MessageSquare size={11} className="mr-1" />
            {session.openCommentCount}
          </Badge>
        ) : null}
        <span>{formatRelativeTime(session.updatedAt)}</span>
      </div>
    </button>
  );
}

/** The reviews you already started, newest first, one click from where you stopped. */
export function RecentReviews({ source, shouldHideLocal = false }: { source?: ReviewSource; shouldHideLocal?: boolean }) {
  const { items } = useAsyncList(async () => (await reviewApi.listRecentSessions(source)) ?? [], [source]);
  const visible = shouldHideLocal ? items.filter((session) => session.source !== 'git') : items;
  if (visible.length === 0) {
    return null;
  }

  return (
    <section className="space-y-2">
      <h2 className="text-[13px] font-semibold text-muted-foreground">{copy.home.recentTitle}</h2>
      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
        {visible.slice(0, 6).map((session) => (
          <RecentCard key={session.id} session={session} />
        ))}
      </div>
    </section>
  );
}
