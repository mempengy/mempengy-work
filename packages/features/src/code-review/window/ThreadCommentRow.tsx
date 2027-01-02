import { Trash2 } from 'lucide-react';
import { personaName } from '@mempengy/feature-api/renderer';
import { Avatar } from '@mempengy/ui/components/ui/avatar';
import { Badge } from '@mempengy/ui/components/ui/badge';
import { Button } from '@mempengy/ui/components/ui/button';
import type { ThreadComment } from '@mempengy/shared/features/code-review/common/types';
import { copy } from '@mempengy/shared/features/code-review/copy';
import { CollapsibleMarkdown } from './CollapsibleMarkdown';
import { ConfirmPopover } from './ConfirmPopover';
import { PengyMarkAvatar } from './PengyMarkAvatar';
import { formatRelativeTime } from './relativeTime';

/** One comment in a thread: who, when, the text, and a hover-revealed menu for rare actions with inline delete confirmation. */
export function ThreadCommentRow({
  comment,
  canDelete,
  isBusy,
  onDelete
}: {
  comment: ThreadComment;
  canDelete: boolean;
  isBusy: boolean;
  onDelete: () => void;
}) {
  const displayAuthor = comment.isAssistant ? personaName() : comment.author;

  return (
    <div className="group/row flex items-start gap-2.5 p-3">
      {comment.isAssistant ? <PengyMarkAvatar size="md" /> : <Avatar name={comment.author} tone="neutral" />}
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5 text-[13px]">
          <span className="font-semibold">{displayAuthor}</span>
          {comment.role && <Badge variant="muted">{comment.role}</Badge>}
          {comment.isOwn && !comment.isAssistant && comment.author.toLowerCase() !== copy.thread.you.toLowerCase() && (
            <Badge variant="muted">{copy.thread.you}</Badge>
          )}
          <span className="text-muted-foreground">{formatRelativeTime(comment.createdAt)}</span>
          <span className="flex-1" />
          {canDelete && (
            <ConfirmPopover title={copy.thread.confirmDelete} confirmLabel={copy.thread.delete} disabled={isBusy} onConfirm={onDelete}>
              <Button
                variant="ghost"
                size="icon-xs"
                aria-label={copy.thread.delete}
                title={copy.thread.delete}
                disabled={isBusy}
                className="opacity-0 transition-opacity duration-150 hover:text-danger focus-visible:opacity-100 group-hover/row:opacity-100"
              >
                <Trash2 size={12} />
              </Button>
            </ConfirmPopover>
          )}
        </div>
        <div className="mt-1">
          <CollapsibleMarkdown text={comment.body} collapsedHeight={180} />
        </div>
      </div>
    </div>
  );
}
