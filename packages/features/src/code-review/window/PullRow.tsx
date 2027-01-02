import { ChevronRight, GitPullRequest, GitPullRequestDraft, Loader2, MessageSquare } from 'lucide-react';
import { gitProviderView } from '@mempengy/feature-api/renderer';
import { Avatar } from '@mempengy/ui/components/ui/avatar';
import { Badge } from '@mempengy/ui/components/ui/badge';
import { copy } from '@mempengy/shared/features/code-review/copy';
import { keyOfTarget, targetForItem, type InboxItem } from './openReview';
import { relativeAge } from './relativeTime';
import { openingReviewKey } from './state';

/** One change request: what it is, who wrote it, how big it is, and how stale. The whole row opens it. */
export function PullRow({ item, showSource, onOpen }: { item: InboxItem; showSource: boolean; onOpen: (item: InboxItem) => void }) {
  const isOpening = openingReviewKey.value === keyOfTarget(targetForItem(item));
  const view = gitProviderView(item.providerId);
  const numbered = view?.changeRequest?.numbered(item.number) ?? `#${item.number}`;
  const StateIcon = item.isDraft ? GitPullRequestDraft : GitPullRequest;

  return (
    <button
      type="button"
      disabled={openingReviewKey.value !== null}
      onClick={() => onOpen(item)}
      className="flex w-full items-center gap-3 px-4 py-3 text-left transition-colors hover:bg-accent/40 disabled:cursor-default disabled:opacity-60"
    >
      <StateIcon size={16} className={item.isDraft ? 'shrink-0 text-muted-foreground' : 'shrink-0 text-success'} />
      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex items-center gap-2">
          <span className="truncate text-[13.5px] font-semibold">{item.title}</span>
          <span className="shrink-0 text-xs text-muted-foreground">{numbered}</span>
          {item.isDraft && (
            <Badge variant="muted" shape="pill">
              {copy.home.draft}
            </Badge>
          )}
        </div>
        <div className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
          {showSource && <Badge variant="muted">{item.serverLabel}</Badge>}
          <span className="truncate">{item.repoSlug}</span>
          <span>·</span>
          <Avatar size="sm" name={item.author} className="size-4 text-[9px]" />
          <span className="shrink-0">{item.author}</span>
          <span>·</span>
          <span className="shrink-0">{relativeAge(item.updatedAt)}</span>
          {item.additions !== undefined && (
            <>
              <span>·</span>
              <span className="shrink-0 tabular-nums text-success">{`+${item.additions}`}</span>
              <span className="shrink-0 tabular-nums text-danger">{`−${item.deletions ?? 0}`}</span>
            </>
          )}
          {item.changedFiles !== undefined && <span className="shrink-0">{`· ${copy.home.filesCount(item.changedFiles)}`}</span>}
        </div>
      </div>
      {item.commentCount ? (
        <Badge variant="muted" shape="pill">
          <MessageSquare size={11} className="mr-1" />
          {item.commentCount}
        </Badge>
      ) : null}
      {isOpening ? (
        <Loader2 size={15} className="shrink-0 animate-spin text-muted-foreground" />
      ) : (
        <ChevronRight size={15} className="shrink-0 text-muted-foreground" />
      )}
    </button>
  );
}
