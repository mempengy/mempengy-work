import { Lock, MessageSquareShare, Sparkles } from 'lucide-preact';
import { useState } from 'preact/hooks';
import { cn } from '../../../src/feature-api/renderer';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import type { PrivateNote, ReviewSource } from '../common/types';
import { copy } from '../copy';
import { closePendingDraftBox, openPendingDraftBox, pendingDraftBoxes, removePrivateNote, reviewApi } from './state';
import { CommentMarkdown } from './CommentMarkdown';
import { remoteLabelOf } from './remote-label';

/** Standalone AI review finding card: private to the user, with an undoable 'Edit & post to GitHub/GitLab'. */
export function StandaloneNoteCard({ sessionId, source, note }: { sessionId: string; source: ReviewSource; note: PrivateNote }) {
  const isRemote = source !== 'git';
  const remoteName = remoteLabelOf(source);
  const openDraft = pendingDraftBoxes.value.find((box) => box.fromNoteId === note.id);
  const [isExpanded, setIsExpanded] = useState(false);
  const isBug = note.severity === 'bug';
  const isLong = note.body.length > 280;

  const dismiss = () => {
    void reviewApi.dismissPrivateNote({ sessionId, noteId: note.id });
    removePrivateNote(note.id);
    if (openDraft) {
      closePendingDraftBox(openDraft.id);
    }
  };

  return (
    <div id={`note-${note.id}`} class="scroll-mt-16 border-y bg-background px-4 py-3 font-sans">
      <div class={cn('max-w-3xl overflow-hidden rounded-r-xl border border-l-[3px] bg-card shadow-card', isBug ? 'border-l-danger' : 'border-l-warning')}>
        <div class="flex items-center gap-2 px-3 pt-2.5 text-xs">
          <span class="grid size-5 shrink-0 place-items-center rounded-full bg-primary text-primary-foreground">
            <Sparkles size={11} />
          </span>
          <span class="min-w-0 truncate text-[13px] font-semibold">{note.shortTitle ?? copy.thread.aiReviewNote}</span>
          {note.severity && <Badge variant={isBug ? 'danger' : 'warning'}>{isBug ? copy.thread.bug : copy.thread.idea}</Badge>}
          <span class="shrink-0 text-muted-foreground">{copy.diff.findingLines(note.line)}</span>
          <span class="flex-1" />
          <span class="flex shrink-0 items-center gap-1 text-muted-foreground">
            <Lock size={11} />
            {copy.thread.onlyYouSee}
          </span>
        </div>

        <div class="px-3 pb-1 pl-10 pt-1.5">
          <div class={cn('relative', isLong && !isExpanded && 'max-h-24 overflow-hidden [mask-image:linear-gradient(to_bottom,black_55%,transparent)]')}>
            <CommentMarkdown text={note.body} />
          </div>
          {isLong && (
            <button type="button" onClick={() => setIsExpanded((previous) => !previous)} class="mt-1 text-xs text-muted-foreground hover:text-foreground">
              {isExpanded ? copy.diff.showLess : copy.diff.showMore}
            </button>
          )}
        </div>

        <div class="flex flex-wrap items-center gap-2 px-3 pb-2.5 pl-10 pt-1.5">
          {isRemote &&
            (openDraft ? (
              <Button variant="outline" size="sm" onClick={() => closePendingDraftBox(openDraft.id)}>
                {copy.thread.cancelDraft(remoteName)}
              </Button>
            ) : (
              <Button
                variant="outline"
                size="sm"
                onClick={() =>
                  openPendingDraftBox({
                    id: `draft-${note.id}`,
                    filePath: note.filePath,
                    side: note.side,
                    line: note.line,
                    fromNoteId: note.id,
                    initialBody: note.suggestedReply || note.body,
                    initialMode: 'public'
                  })
                }
              >
                <MessageSquareShare size={12} />
                {copy.thread.editAndPost(remoteName)}
              </Button>
            ))}
          <span class="flex-1" />
          <Button variant="ghost" size="sm" onClick={dismiss}>
            {copy.thread.dismiss}
          </Button>
        </div>
      </div>
    </div>
  );
}
