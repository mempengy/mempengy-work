import { MessageSquareReply, MessageSquareShare, Lock } from 'lucide-preact';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { cn, ipcErrorMessage, notice, personaName } from '../../../src/feature-api/renderer';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { useAnimatedPresence } from '@/components/ui/motion';
import type { PrivateNote, ReviewSource } from '../common/types';
import { copy } from '../copy';
import { CommentMarkdown } from './CommentMarkdown';
import { FindingReplies } from './FindingReplies';
import { PengyMarkAvatar } from './PengyMarkAvatar';
import { isFresh } from './relativeTime';
import { remoteLabelOf } from './remote-label';
import { ReviewComposer } from './ReviewComposer';
import { addPendingAnswer, appendPrivateNote, closePendingDraftBox, openPendingDraftBox, pendingDraftBoxes, removePrivateNote, reviewApi } from './state';

/** The box under a finding for asking the agent more. Always private; it never posts anything. Unfolds smoothly from the finding. */
function FindingReplyBox({
  isOpen,
  note,
  sessionId,
  remoteName,
  onClose
}: {
  isOpen: boolean;
  note: PrivateNote;
  sessionId: string;
  remoteName: string;
  onClose: () => void;
}) {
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

  const { mounted } = useAnimatedPresence(isOpen, 220);

  return (
    <div
      class={cn('grid transition-[grid-template-rows,opacity] duration-200 ease-[var(--ease)]', isOpen && 'border-t')}
      style={{ gridTemplateRows: isOpen ? '1fr' : '0fr', opacity: isOpen ? 1 : 0 }}
      aria-hidden={!isOpen}
    >
      <div class="min-h-0 overflow-hidden">
        {mounted && (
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
            rows={1}
            isPrivateOnly
            autoFocus={isOpen}
          />
        )}
      </div>
    </div>
  );
}

const COLLAPSED_BODY_PX = 120;
const OVERFLOW_SLOP_PX = 20;

/** The finding's text as Markdown, smoothly expanding only when content meaningfully overflows the preview height. */
function FindingBody({ text }: { text: string }) {
  const contentRef = useRef<HTMLDivElement>(null);
  const [isExpanded, setIsExpanded] = useState(false);
  const [fullHeight, setFullHeight] = useState(0);
  const [isOverflowing, setIsOverflowing] = useState(false);

  useLayoutEffect(() => {
    const element = contentRef.current;
    if (!element) {
      return;
    }

    const measure = () => {
      const scrollHeight = element.scrollHeight;
      setFullHeight(scrollHeight);
      setIsOverflowing(scrollHeight > COLLAPSED_BODY_PX + OVERFLOW_SLOP_PX);
    };

    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);

    return () => observer.disconnect();
  }, [text]);

  return (
    <div class="px-3 pb-1 pl-11 pt-1.5">
      <div
        ref={contentRef}
        class={cn(
          'relative overflow-hidden transition-[max-height] duration-250 ease-[var(--ease)]',
          isOverflowing && !isExpanded && '[mask-image:linear-gradient(to_bottom,black_62%,transparent)]'
        )}
        style={{ maxHeight: isOverflowing && !isExpanded ? `${COLLAPSED_BODY_PX}px` : fullHeight ? `${fullHeight}px` : undefined }}
      >
        <CommentMarkdown text={text} />
      </div>
      {isOverflowing && (
        <button
          type="button"
          onClick={() => setIsExpanded((previous) => !previous)}
          class="mt-1 cursor-pointer text-xs font-medium text-muted-foreground transition-colors hover:text-foreground"
        >
          {isExpanded ? copy.diff.showLess : copy.diff.showMore}
        </button>
      )}
    </div>
  );
}

function FindingHeader({ note, isBug }: { note: PrivateNote; isBug: boolean }) {
  return (
    <div class="flex items-center gap-2 px-3 pt-2.5 text-xs">
      <PengyMarkAvatar size="sm" />
      <span class="min-w-0 truncate text-[13px] font-semibold">{note.shortTitle ?? copy.thread.aiReviewNote}</span>
      {note.severity && <Badge variant={isBug ? 'danger' : 'warning'}>{isBug ? copy.thread.bug : copy.thread.idea}</Badge>}
      <span class="shrink-0 tabular-nums text-muted-foreground">{copy.diff.findingLines(note.line)}</span>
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
  const [isDismissing, setIsDismissing] = useState(false);
  const isBug = note.severity === 'bug';
  const [isMounted, setIsMounted] = useState(!isFresh(note.createdAt));

  useEffect(() => {
    if (!isMounted) {
      const frame = requestAnimationFrame(() => setIsMounted(true));

      return () => cancelAnimationFrame(frame);
    }
  }, [isMounted]);

  const dismiss = () => {
    setIsDismissing(true);
    setTimeout(() => {
      void reviewApi.dismissPrivateNote({ sessionId, noteId: note.id });
      removePrivateNote(note.id);
      if (openDraft) {
        closePendingDraftBox(openDraft.id);
      }
    }, 200);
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

  const isVisible = isMounted && !isDismissing;

  return (
    <div
      id={`note-${note.id}`}
      class="grid scroll-mt-16 transition-[grid-template-rows,opacity] duration-200 ease-[var(--ease)]"
      style={{ gridTemplateRows: isVisible ? '1fr' : '0fr', opacity: isVisible ? 1 : 0 }}
    >
      <div class="min-h-0 overflow-hidden">
        <div class="border-y bg-background px-4 py-3 font-sans">
          <div
            data-cr-card
            class={cn('max-w-4xl overflow-hidden rounded-r-xl border border-l-[3px] bg-card shadow-card', isBug ? 'border-l-danger' : 'border-l-warning')}
          >
            <FindingHeader note={note} isBug={isBug} />

            <FindingBody text={note.body} />

            <div class="flex flex-wrap items-center gap-2 px-3 pb-2.5 pl-11 pt-1.5">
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

            <FindingReplyBox isOpen={isReplying} note={note} sessionId={sessionId} remoteName={remoteName} onClose={() => setIsReplying(false)} />
          </div>
        </div>
      </div>
    </div>
  );
}
