import { Ellipsis, Sparkles, Trash2 } from 'lucide-preact';
import { Avatar } from '@/components/ui/avatar';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Menu, MenuContent, MenuItem, MenuTrigger } from '@/components/ui/menu';
import type { ThreadComment } from '../common/types';
import { copy } from '../copy';
import { CommentMarkdown } from './CommentMarkdown';
import { formatRelativeTime } from './relativeTime';

/** One comment in a thread: who, when, the text, and a menu for the rare actions. */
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
  return (
    <div class="flex items-start gap-2.5 p-3">
      <Avatar name={comment.author} tone={comment.isAssistant ? 'brand' : 'neutral'}>
        {comment.isAssistant ? <Sparkles size={12} /> : undefined}
      </Avatar>
      <div class="min-w-0 flex-1">
        <div class="flex items-center gap-1.5 text-xs">
          <span class="font-semibold">{comment.author}</span>
          {comment.role && <Badge variant="muted">{comment.role}</Badge>}
          {comment.isOwn && comment.author.toLowerCase() !== copy.thread.you.toLowerCase() && <Badge variant="muted">{copy.thread.you}</Badge>}
          <span class="text-muted-foreground">{formatRelativeTime(comment.createdAt)}</span>
          <span class="flex-1" />
          {canDelete && (
            <Menu>
              <MenuTrigger asChild>
                <Button variant="ghost" size="icon-xs" aria-label={copy.thread.moreActions} title={copy.thread.moreActions} disabled={isBusy}>
                  <Ellipsis size={13} />
                </Button>
              </MenuTrigger>
              <MenuContent align="end" class="min-w-36">
                <MenuItem onSelect={onDelete} class="text-danger">
                  <Trash2 size={13} />
                  {copy.thread.delete}
                </MenuItem>
              </MenuContent>
            </Menu>
          )}
        </div>
        <div class="mt-1">
          <CommentMarkdown text={comment.body} />
        </div>
      </div>
    </div>
  );
}
