import { ChevronRight, GitPullRequest, GitPullRequestDraft, Loader2, MessageSquare } from 'lucide-preact';
import { Avatar } from '@mempengy/ui/components/ui/avatar';
import { Badge } from '@mempengy/ui/components/ui/badge';
import { copy } from '@mempengy/shared/features/code-review/copy';
import { keyOfTarget, targetForItem, type InboxItem } from './openReview';
import { relativeAge } from './relativeTime';
import { openingReviewKey } from './state';

/** One pull or merge request: what it is, who wrote it, how big it is, and how stale. The whole row opens it. */
export function PullRow({ item, showSource, onOpen }: { item: InboxItem; showSource: boolean; onOpen: (item: InboxItem) => void }) {
  const isOpening = openingReviewKey.value === keyOfTarget(targetForItem(item));
  const prefix = item.source === 'github' ? '#' : '!';
  const StateIcon = item.isDraft ? GitPullRequestDraft : GitPullRequest;

  return (
    <button
      type="button"
      disabled={openingReviewKey.value !== null}
      onClick={() => onOpen(item)}
      class="flex w-full items-center gap-3 px-4 py-3 text-left transition-colors hover:bg-accent/40 disabled:cursor-default disabled:opacity-60"
    >
      <StateIcon size={16} class={item.isDraft ? 'shrink-0 text-muted-foreground' : 'shrink-0 text-success'} />
      <div class="min-w-0 flex-1 space-y-1">
        <div class="flex items-center gap-2">
          <span class="truncate text-[13.5px] font-semibold">{item.title}</span>
          <span class="shrink-0 text-xs text-muted-foreground">{`${prefix}${item.number}`}</span>
          {item.isDraft && (
            <Badge variant="muted" shape="pill">
              {copy.home.draft}
            </Badge>
          )}
        </div>
        <div class="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
          {showSource && <Badge variant="muted">{item.source === 'github' ? copy.sources.github : copy.sources.gitlab}</Badge>}
          <span class="truncate">{item.repoSlug}</span>
          <span>·</span>
          <Avatar size="sm" name={item.author} class="size-4 text-[9px]" />
          <span class="shrink-0">{item.author}</span>
          <span>·</span>
          <span class="shrink-0">{relativeAge(item.updatedAt)}</span>
          {item.additions !== undefined && (
            <>
              <span>·</span>
              <span class="shrink-0 tabular-nums text-success">{`+${item.additions}`}</span>
              <span class="shrink-0 tabular-nums text-danger">{`−${item.deletions ?? 0}`}</span>
            </>
          )}
          {item.changedFiles !== undefined && <span class="shrink-0">{`· ${copy.home.filesCount(item.changedFiles)}`}</span>}
        </div>
      </div>
      {item.commentCount ? (
        <Badge variant="muted" shape="pill">
          <MessageSquare size={11} class="mr-1" />
          {item.commentCount}
        </Badge>
      ) : null}
      {isOpening ? (
        <Loader2 size={15} class="shrink-0 animate-spin text-muted-foreground" />
      ) : (
        <ChevronRight size={15} class="shrink-0 text-muted-foreground" />
      )}
    </button>
  );
}
