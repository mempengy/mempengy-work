import { Check, CircleAlert, LoaderCircle, MessageSquare } from 'lucide-preact';
import { useEffect, useState } from 'preact/hooks';
import { stateOf } from '@/agent';
import { api } from '@/api';
import { docsOf } from '@/docs';
import { setPane } from '@/layout';
import { openTab } from '@/tabs';
import type { Block, TState } from '../../../../shared/transcript';
import type { Comment } from '../../../../shared/ipc';
import { copy } from '../../../../themes/active';
import { personaName } from '../../state';
import { Button } from '../ui/button';
import { usePaneThreadId } from '@/pane-context';
import type { CommentsStore } from '../comments/store';
import { useCommentsStore } from '@/components/pane-view';

const EDITS = new Set([
  'artifact_edit',
  'artifact_section',
  'artifact_block',
  'office_replace',
  'office_pptx_edit',
  'office_pptx_replace_slide',
  'office_xlsx_write'
]);

/** How the turn that began with this message went. */
function turnOf({ blocks, status }: TState, messageId: number) {
  const start = blocks.findIndex((block) => block.id === messageId);
  const later = start < 0 ? [] : blocks.slice(start + 1);
  const end = later.findIndex((block) => block.kind === 'user');
  const turn: Block[] = end < 0 ? later : later.slice(0, end);
  const isLatest = start >= 0 && end < 0;

  return {
    isWorking: isLatest && (status === 'running' || status === 'approval'),
    isUnfinished: isLatest && (status === 'stopped' || status === 'error'),
    hasEdited: turn.some((block) => block.kind === 'tool' && block.state === 'done' && EDITS.has(block.name))
  };
}

/** The comment the message is about, for its words and its document. */
function useComment(threadId: string | null, commentId: number) {
  const [comment, setComment] = useState<Comment>();
  useEffect(() => {
    if (threadId) {
      void api.comments.list(threadId, 0).then((all) => setComment(all.find((candidate) => candidate.id === commentId)));
    }
  }, [threadId, commentId]);

  return comment;
}

function openThread({ selectComment, showComments }: CommentsStore, threadId: string, comment: Comment) {
  const artifact = docsOf(threadId).find((candidate) => candidate.id === comment.docId);
  if (artifact) {
    openTab(threadId, { kind: artifact.kind, id: artifact.id });
    setPane(threadId, true);
    showComments();
    selectComment(comment.id);
  }
}

/** A comment the chat's agent was asked about: one line in the chat, since what is said is said in the thread. */
export function CommentAskRow({ messageId, commentId }: { messageId: number; commentId: number }) {
  const store = useCommentsStore();
  const threadId = usePaneThreadId();
  const comment = useComment(threadId, commentId);
  const { isWorking, isUnfinished, hasEdited } = turnOf(stateOf(threadId ?? ''), messageId);
  const name = personaName();
  const answered = hasEdited ? copy.editor.comments.chatEdited : copy.editor.comments.chatAnswered;
  const ended = isUnfinished ? copy.editor.comments.chatUnfinished(name) : answered;
  const Icon = isUnfinished ? CircleAlert : Check;

  return (
    <div class="mt-4 flex items-center gap-2.5 rounded-lg border bg-card px-3 py-2 text-[13px]">
      <MessageSquare size={14} class="shrink-0 text-muted-foreground" aria-hidden />
      <div class="min-w-0 flex-1">
        <div class="truncate">{copy.editor.comments.chatLabel(comment?.quote ?? '')}</div>
        <div class="flex items-center gap-1 text-[11px] text-muted-foreground" aria-live="polite">
          {isWorking ? <LoaderCircle size={11} class="animate-spin" aria-hidden /> : <Icon size={11} aria-hidden />}
          {isWorking ? copy.editor.comments.chatWorking(name) : ended}
        </div>
      </div>
      {threadId && comment && (
        <Button variant="ghost" size="sm" onClick={() => openThread(store, threadId, comment)}>
          {copy.editor.comments.view}
        </Button>
      )}
    </div>
  );
}
