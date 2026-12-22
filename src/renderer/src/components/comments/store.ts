import { computed, signal } from '@preact/signals';
import type { Comment } from '../../../../shared/ipc';
import { api } from '@/api';

/** Id of the document shown in the editor; comments belong to it. */
export const currentDoc = signal<number | null>(null);
export const comments = signal<Comment[]>([]);
export const commentsOpen = signal(false);
export const focusedComment = signal<number | null>(null);
export const openCount = computed(() => comments.value.filter((comment) => comment.parentId === null && !comment.resolved).length);

export async function loadComments(threadId: string | null, docId: number | null) {
  comments.value = threadId && docId ? await api.comments.list(threadId, docId) : [];
}
