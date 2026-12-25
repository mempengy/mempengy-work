import { Lock, MessageSquareReply, MessageSquareShare, Sparkles } from 'lucide-preact';
import { useState } from 'preact/hooks';
import { cn, ipcErrorMessage, notice, personaName } from '../../../src/feature-api/renderer';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import type { PrivateNote, ReviewSource } from '../common/types';
import { copy } from '../copy';
import { CommentMarkdown } from './CommentMarkdown';
import { FindingReplies } from './FindingReplies';
import { isFresh } from './relativeTime';
import { remoteLabelOf } from './remote-label';
import { ReviewComposer } from './ReviewComposer';
import { addPendingAnswer, appendPrivateNote, closePendingDraftBox, openPendingDraftBox, pendingDraftBoxes, removePrivateNote, reviewApi } from './state';

/** The box under a finding for asking the agent more. Always private; it never posts anything. */
function FindingReplyBox({ note, sessionId, remoteName, onClose }: { note: PrivateNote; sessionId: string; remoteName: string; onClose: () => void }) {
  const persona = personaName();
  const [draft, setDraft] = useState('');
  const [isBusy, setIsBusy] = useState(false);

  const sendReply = async () => {
    const question = draft.trim();
    if (!question) {
      return;
    }

    setIsBusy(true);
    try {
      const { runId, userNote } = await reviewApi.askPrivateNote({
        sessionId,
        filePath: note.filePath,
        side: note.side,
        line: note.line,
        question,
        parentNoteId: note.id
      });
      appendPrivateNote(userNote);
      addPendingAnswer({ key: `note:${note.id}`, sessionId, runId });
      setDraft('');
      onClose();
    } catch (e) {
      notice.value = ipcErrorMessage(e);
    } finally {
      setIsBusy(false);
    }
  };

  return (
    <div class="enter border-t">
      <ReviewComposer
        isFlat
        isRemote={false}
        remoteName={remoteName}
        persona={persona}
        mode="private"
        onModeChange={() => undefined}
        value={draft}
        onValueChange={setDraft}
        onSubmit={() => void sendReply()}
        submitLabel={copy.thread.send}
        onCancel={onClose}
        onMoveToPrivate={() => undefined}
        isBusy={isBusy}
        rows={2}
        isPrivateOnly
        autoFocus
      />
    </div>
  );
}

/** The finding's text as Markdown, cut to a few lines until asked for. */
function FindingBody({ text }: { text: string }) {
  const [isExpanded, setIsExpanded] = useState(false);
  const isLong = text.length > 280;

  return (
    <div class="px-3 pb-1 pl-10 pt-1.5">
      <div class={cn('relative', isLong && !isExpanded && 'max-h-24 overflow-hidden [mask-image:linear-gradient(to_bottom,black_55%,transparent)]')}>
        <CommentMarkdown text={text} />
      </div>
      {isLong && (
        <button type="button" onClick={() => setIsExpanded((previous) => !previous)} class="mt-1 text-xs text-muted-foreground hover:text-foreground">
          {isExpanded ? copy.diff.showLess : copy.diff.showMore}
        </button>
      )}
    </div>
  );
}

function FindingHeader({ note, isBug }: { note: PrivateNote; isBug: boolean }) {
  return (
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
  );
}

/** A finding of the AI review: private to the user, with a private conversation under it and an undoable "Edit & post". */
export function StandaloneNoteCard({
  sessionId,
  source,
  note,
  replies
}: {
  sessionId: string;
  source: ReviewSource;
  note: PrivateNote;
  replies: PrivateNote[];
}) {
  const isRemote = source !== 'git';
  const remoteName = remoteLabelOf(source);
  const persona = personaName();
  const openDraft = pendingDraftBoxes.value.find((box) => box.fromNoteId === note.id);
  const [isReplying, setIsReplying] = useState(false);
  const isBug = note.severity === 'bug';

  const dismiss = () => {
    void reviewApi.dismissPrivateNote({ sessionId, noteId: note.id });
    removePrivateNote(note.id);
    if (openDraft) {
      closePendingDraftBox(openDraft.id);
    }
  };

  const editAndPost = () =>
    openPendingDraftBox({
      id: `draft-${note.id}`,
      filePath: note.filePath,
      side: note.side,
      line: note.line,
      fromNoteId: note.id,
      initialBody: note.suggestedReply || note.body,
      initialMode: 'public'
    });

  return (
    <div id={`note-${note.id}`} class={cn('scroll-mt-16 border-y bg-background px-4 py-3 font-sans', isFresh(note.createdAt) && 'enter')}>
      <div class={cn('max-w-3xl overflow-hidden rounded-r-xl border border-l-[3px] bg-card shadow-card', isBug ? 'border-l-danger' : 'border-l-warning')}>
        <FindingHeader note={note} isBug={isBug} />

        <FindingBody text={note.body} />

        <div class="flex flex-wrap items-center gap-2 px-3 pb-2.5 pl-10 pt-1.5">
          <Button variant="outline" size="sm" onClick={() => setIsReplying(true)} disabled={isReplying}>
            <MessageSquareReply size={12} />
            {copy.thread.replyButton(persona)}
          </Button>
          {isRemote &&
            (openDraft ? (
              <Button variant="outline" size="sm" onClick={() => closePendingDraftBox(openDraft.id)}>
                {copy.thread.cancelDraft(remoteName)}
              </Button>
            ) : (
              <Button variant="outline" size="sm" onClick={editAndPost}>
                <MessageSquareShare size={12} />
                {copy.thread.editAndPost(remoteName)}
              </Button>
            ))}
          <span class="flex-1" />
          <Button variant="ghost" size="sm" onClick={dismiss}>
            {copy.thread.dismiss}
          </Button>
        </div>

        {(replies.length > 0 || isReplying) && <FindingReplies findingId={note.id} replies={replies} />}

        {isReplying && <FindingReplyBox note={note} sessionId={sessionId} remoteName={remoteName} onClose={() => setIsReplying(false)} />}
      </div>
    </div>
  );
}
