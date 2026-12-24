import { computed, effect, signal } from '@preact/signals';
import type { Comment } from '../../../../shared/ipc';
import { api } from '@/api';
import { activeId } from '@/state';
import { layoutOf } from '@/tabs';

/** Id of the document shown in the editor; comments belong to it. */
export const currentDoc = signal<number | null>(null);
export const comments = signal<Comment[]>([]);
/** The user opened the comments. A wide enough pane shows them without this. */
export const commentsOpen = signal(false);
/** The document pane has room for the comments beside the text. */
export const commentsDocked = signal(false);
/** The user put the column away. */
export const commentsHidden = signal(false);
export const focusedComment = signal<number | null>(null);
/** The thread opened beside the text. Unlike the focused one, pointing at a passage does not change it. */
export const selectedComment = signal<number | null>(null);

export function selectComment(id: number | null) {
  selectedComment.value = id;
  focusedComment.value = id;
}
export const openCount = computed(() => comments.value.filter((comment) => comment.parentId === null && !comment.resolved).length);

/** Whether the comments are on screen. */
export const commentsShown = computed(() => commentsOpen.value || (commentsDocked.value && !commentsHidden.value && openCount.value > 0));

export function showComments() {
  commentsHidden.value = false;
  commentsOpen.value = true;
}

export function hideComments() {
  // Closing them over the text says nothing about the column.
  if (commentsDocked.value) {
    commentsHidden.value = true;
  }

  commentsOpen.value = false;
}

export const toggleComments = () => (commentsShown.value ? hideComments() : showComments());

// Comments the user opened belong to the tab they were opened on.
const tabOnScreen = computed(() => `${activeId.value}:${layoutOf(activeId.value).active}`);
effect(() => {
  void tabOnScreen.value;
  commentsOpen.value = false;
  selectedComment.value = null;
});

export async function loadComments(threadId: string | null, docId: number | null) {
  const next = threadId && docId ? await api.comments.list(threadId, docId) : [];
  // A save reloads them in case its edit moved one. Most do not, and then nothing is drawn again.
  if (JSON.stringify(next) !== JSON.stringify(comments.peek())) {
    comments.value = next;
  }
}
