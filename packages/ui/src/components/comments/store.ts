import { computed, effect, signal } from '@preact/signals-react';
import type { Comment } from '@mempengy/shared/ipc';
import { api } from '@/api';
import { layoutOf } from '@/tabs';

type CommentsListener = (chat: string, docId: number) => void;

/** The comment stores of every split pane, told when one finds a document's comments changed. */
const commentsListeners = new Set<CommentsListener>();

/**
 * Keeps one pane's comments in step with other split panes on the same document. A pane that finds them changed tells the
 * others, which load them again. They find nothing new, and so tell no one back.
 */
function createPaneSync(load: (chat: string, docId: number) => Promise<void>) {
  /** The document whose comments the pane holds. */
  let loadedFor: { chat: string; docId: number } | null = null;
  const reloadIfShowing: CommentsListener = (chat, docId) => {
    if (loadedFor?.chat === chat && loadedFor.docId === docId) {
      void load(chat, docId);
    }
  };

  return {
    noteLoading: (chat: string | null, docId: number | null) => (loadedFor = chat && docId ? { chat, docId } : null),
    /** Called before the changed comments are put in place of `previous`. A pane switching documents has nothing to tell. */
    tellOthers: (chat: string | null, docId: number | null, previous: Comment[]) => {
      if (!chat || !docId || previous.some((comment) => comment.docId !== docId)) {
        return;
      }

      for (const listener of commentsListeners) {
        if (listener !== reloadIfShowing) {
          listener(chat, docId);
        }
      }
    },
    /** Returns how to stop hearing about other panes' changes. */
    listen: () => {
      commentsListeners.add(reloadIfShowing);

      return () => void commentsListeners.delete(reloadIfShowing);
    }
  };
}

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

  const paneSync = createPaneSync((chat, docId) => loadComments(chat, docId));
  const loadComments = async (chat: string | null, docId: number | null) => {
    paneSync.noteLoading(chat, docId);
    const next = chat && docId ? await api.comments.list(chat, docId) : [];
    // A save reloads them in case its edit moved one. Most do not, and then nothing is drawn again.
    if (JSON.stringify(next) !== JSON.stringify(comments.peek())) {
      paneSync.tellOthers(chat, docId, comments.peek());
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
    listenToOtherPanes: paneSync.listen,
    watchTab
  };
}

export type CommentsStore = ReturnType<typeof createCommentsStore>;
