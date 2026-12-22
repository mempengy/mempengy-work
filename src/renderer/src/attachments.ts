import { computed, signal } from '@preact/signals';
import { classify, MAX_PER_MESSAGE, type Attachment } from '../../shared/attachments';
import { activeId, notice } from './state';
import { api } from './api';
import { ipcErrorMessage } from '@/lib/errors';
import { copy } from '../../themes/active';

export type { Attachment };

/** Files waiting to go with the next message. `preview` is a local picture URL for images. */
export interface Pending {
  att: Attachment;
  preview?: string;
}
const pendingByKey = signal<Record<string, Pending[]>>({});
/** Where the files of a chat that does not exist yet are kept. */
const NEW_CHAT = '__draft__';
const keyOf = () => activeId.value ?? NEW_CHAT;

export const pending = computed(() => pendingByKey.value[keyOf()] ?? []);

/** Read files the user picked, dropped or pasted, and hand them to the main process. Problems go to the notice bar. */
export async function addFiles(files: File[]) {
  for (const file of files) {
    if (pending.value.length >= MAX_PER_MESSAGE) {
      notice.value = copy.app.tooManyFiles(MAX_PER_MESSAGE);
      break;
    }

    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const verdict = classify(file.name, file.type, bytes.byteLength, bytes.subarray(0, 8000));
      if (!verdict.ok) {
        notice.value = verdict.reason;
        continue;
      }

      const att = await api.attachments.add(file.name || 'pasted-image.png', file.type, bytes);
      const key = keyOf();
      const cur = pendingByKey.value[key] ?? [];
      pendingByKey.value = { ...pendingByKey.value, [key]: [...cur, { att, preview: att.kind === 'image' ? URL.createObjectURL(file) : undefined }] };
    } catch (e) {
      notice.value = ipcErrorMessage(e);
    }
  }
}

export function removePending(id: string) {
  const key = keyOf();
  const cur = pendingByKey.value[key] ?? [];
  const pendingItem = cur.find((item) => item.att.id === id);
  if (pendingItem?.preview) {
    URL.revokeObjectURL(pendingItem.preview);
  }

  pendingByKey.value = { ...pendingByKey.value, [key]: cur.filter((item) => item.att.id !== id) };
  void api.attachments.remove(id);
}

/** Files picked before the chat existed go with it once it is made. */
export function movePending(from: string | null, to: string) {
  const { [from ?? NEW_CHAT]: moved = [], ...rest } = pendingByKey.value;
  pendingByKey.value = { ...rest, [to]: [...(rest[to] ?? []), ...moved] };
}

/** After sending, the files belong to the message: forget them here without deleting them. */
export function releasePending(chatId: string, sent: Attachment[]) {
  const isSent = (item: Pending) => sent.some((attachment) => attachment.id === item.att.id);
  const waiting = pendingByKey.value[chatId] ?? [];
  for (const { preview } of waiting.filter(isSent)) {
    if (preview) {
      URL.revokeObjectURL(preview);
    }
  }

  if (waiting.some(isSent)) {
    pendingByKey.value = { ...pendingByKey.value, [chatId]: waiting.filter((item) => !isSent(item)) };
  }
}

const thumbs = new Map<string, Promise<string | null>>();

/** A picture for a sent message, loaded once from the main process. */
export const thumbOf = (id: string) => {
  let thumbnail = thumbs.get(id);
  if (!thumbnail) {
    thumbs.set(id, (thumbnail = api.attachments.data(id)));
  }

  return thumbnail;
};

export const sizeLabel = (bytes: number) => {
  if (bytes >= 1024 * 1024) {
    return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  }

  return bytes >= 1024 ? `${Math.round(bytes / 1024)} KB` : `${bytes} B`;
};
