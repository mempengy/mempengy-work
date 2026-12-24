import { computed, effect, signal } from '@preact/signals';
import type { Comment } from '../../../../shared/ipc';
import { api } from '@/api';
import { layoutOf } from '@/tabs';

/** The comments of the document in one split pane, and what the user has opened of them. */
export function createCommentsStore(paneId?: string) {
  /** The chat the pane shows. */
  const threadId = signal<string | null>(null);
  const comments = signal<Comment[]>([]);
  /** The user opened the comments. A wide enough pane shows them without this. */
  const commentsOpen = signal(false);
  /** The document pane has room for the comments beside the text. */
  const commentsDocked = signal(false);
  /** The user put the column away. */
  const commentsHidden = signal(false);
  const focusedComment = signal<number | null>(null);
  /** The thread opened beside the text. Unlike the focused one, pointing at a passage does not change it. */
  const selectedComment = signal<number | null>(null);

  const selectComment = (id: number | null) => {
    selectedComment.value = id;
    focusedComment.value = id;
  };

  const openCount = computed(() => comments.value.filter((comment) => comment.parentId === null && !comment.resolved).length);

  /** Whether the comments are on screen. */
  const commentsShown = computed(() => commentsOpen.value || (commentsDocked.value && !commentsHidden.value && openCount.value > 0));

  const showComments = () => {
    commentsHidden.value = false;
    commentsOpen.value = true;
  };

  const hideComments = () => {
    // Closing them over the text says nothing about the column.
    if (commentsDocked.value) {
      commentsHidden.value = true;
    }

    commentsOpen.value = false;
  };

  const toggleComments = () => (commentsShown.value ? hideComments() : showComments());

  const loadComments = async (chat: string | null, docId: number | null) => {
    const next = chat && docId ? await api.comments.list(chat, docId) : [];
    // A save reloads them in case its edit moved one. Most do not, and then nothing is drawn again.
    if (JSON.stringify(next) !== JSON.stringify(comments.peek())) {
      comments.value = next;
    }
  };

  // Comments the user opened belong to the tab they were opened on.
  const tabOnScreen = computed(() => `${threadId.value}:${layoutOf(threadId.value, paneId || undefined).active}`);
  /** Returns how to stop watching the tab on screen. */
  const watchTab = () =>
    effect(() => {
      void tabOnScreen.value;
      commentsOpen.value = false;
      selectedComment.value = null;
    });

  return {
    threadId,
    comments,
    commentsOpen,
    commentsDocked,
    commentsHidden,
    focusedComment,
    selectedComment,
    openCount,
    commentsShown,
    selectComment,
    showComments,
    hideComments,
    toggleComments,
    loadComments,
    watchTab
  };
}

export type CommentsStore = ReturnType<typeof createCommentsStore>;
