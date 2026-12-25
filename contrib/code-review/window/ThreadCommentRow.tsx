import { Ellipsis, Trash2 } from 'lucide-preact';
import { useState } from 'preact/hooks';
import { personaName } from '../../../src/feature-api/renderer';
import { Avatar } from '@/components/ui/avatar';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Menu, MenuContent, MenuItem, MenuTrigger } from '@/components/ui/menu';
import type { ThreadComment } from '../common/types';
import { copy } from '../copy';
import { CollapsibleMarkdown } from './CollapsibleMarkdown';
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
  const [isConfirmingDelete, setIsConfirmingDelete] = useState(false);
  const displayAuthor = comment.isAssistant ? personaName() : comment.author;

  return (
    <div class="group/row flex items-start gap-2.5 p-3">
      {comment.isAssistant ? <PengyMarkAvatar size="md" /> : <Avatar name={comment.author} tone="neutral" />}
      <div class="min-w-0 flex-1">
        <div class="flex items-center gap-1.5 text-xs">
          <span class="font-semibold">{displayAuthor}</span>
          {comment.role && <Badge variant="muted">{comment.role}</Badge>}
          {comment.isOwn && !comment.isAssistant && comment.author.toLowerCase() !== copy.thread.you.toLowerCase() && (
            <Badge variant="muted">{copy.thread.you}</Badge>
          )}
          <span class="text-muted-foreground">{formatRelativeTime(comment.createdAt)}</span>
          <span class="flex-1" />
          {canDelete &&
            (isConfirmingDelete ? (
              <div class="cr-chip-in flex items-center gap-1">
                <span class="text-[11px] font-medium text-danger">{copy.thread.confirmDelete}</span>
                <Button variant="ghost" size="xs" onClick={() => setIsConfirmingDelete(false)}>
                  {copy.thread.cancel}
                </Button>
                <Button
                  variant="outline"
                  size="xs"
                  disabled={isBusy}
                  class="border-danger/35 text-danger hover:bg-danger/10"
                  onClick={() => {
                    setIsConfirmingDelete(false);
                    onDelete();
                  }}
                >
                  {copy.thread.delete}
                </Button>
              </div>
            ) : (
              <div class="opacity-0 transition-opacity duration-150 focus-within:opacity-100 group-hover/row:opacity-100">
                <Menu>
                  <MenuTrigger asChild>
                    <Button variant="ghost" size="icon-xs" aria-label={copy.thread.moreActions} title={copy.thread.moreActions} disabled={isBusy}>
                      <Ellipsis size={13} />
                    </Button>
                  </MenuTrigger>
                  <MenuContent align="end" class="min-w-36">
                    <MenuItem onSelect={() => setIsConfirmingDelete(true)} class="text-danger">
                      <Trash2 size={13} />
                      {copy.thread.delete}
                    </MenuItem>
                  </MenuContent>
                </Menu>
              </div>
            ))}
        </div>
        <div class="mt-1">
          <CollapsibleMarkdown text={comment.body} collapsedHeight={180} />
        </div>
      </div>
    </div>
  );
}
