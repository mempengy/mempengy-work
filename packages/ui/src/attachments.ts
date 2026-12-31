import { effect, signal } from '@preact/signals-react';
import { classify, MAX_PER_MESSAGE, type Attachment } from '@mempengy/shared/attachments';
import { notice } from './state';
import { invokeAtPlace } from './api';
import { ipcErrorMessage } from '@/lib/errors';
import { copy } from '@mempengy/themes/active';
import { keepPerPane, keyedForPane, keyedOfPane, openPanes } from './state/pane-workspace';
import { draftPlace, focusedNewChat, newChatIn } from './state/drafts';
import { placeOf } from './state/library';

export type { Attachment };

/** Files waiting to go with the next message. `preview` is a local picture URL for images. */
export interface Pending {
  att: Attachment;
  preview?: string;
}
const pendingByKey = signal<Record<string, Pending[]>>({});

/** `key` names a chat, or the composer of one that does not exist yet (`useComposerKey`). */
export const pendingOf = (key: string) => pendingByKey.value[key] ?? [];

/** Read files the user picked, dropped or pasted, and hand them to the main process. Problems go to the notice bar. */
export async function addFiles(key: string, files: File[]) {
  const separator = key.indexOf(' ');
  const paneId = key.slice(0, separator);
  const threadId = key.slice(separator + 1);
  const placeId = threadId === '__new__' ? draftPlace(paneId ? newChatIn(paneId) : focusedNewChat()) : placeOf(threadId);
  for (const file of files) {
    if (pendingOf(key).length >= MAX_PER_MESSAGE) {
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

      const att = await invokeAtPlace(placeId, 'attachments:add', file.name || 'pasted-image.png', file.type, bytes);
      const cur = pendingByKey.value[key] ?? [];
      pendingByKey.value = { ...pendingByKey.value, [key]: [...cur, { att, preview: att.kind === 'image' ? URL.createObjectURL(file) : undefined }] };
    } catch (e) {
      notice.value = ipcErrorMessage(e);
    }
  }
}

export function removePending(key: string, id: string) {
  const cur = pendingByKey.value[key] ?? [];
  const pendingItem = cur.find((item) => item.att.id === id);
  if (pendingItem?.preview) {
    URL.revokeObjectURL(pendingItem.preview);
  }

  pendingByKey.value = { ...pendingByKey.value, [key]: cur.filter((item) => item.att.id !== id) };
  void invokeAtPlace(placeOf(id), 'attachments:remove', id);
}

/** Files picked before the chat existed go with it once it is made. */
export function movePending(from: string, to: string) {
  const { [from]: moved = [], ...rest } = pendingByKey.value;
  pendingByKey.value = { ...rest, [to]: [...(rest[to] ?? []), ...moved] };
}

/** After sending, the files belong to the message: forget them here without deleting them. */
export function releasePending(key: string, sent: Attachment[]) {
  const isSent = (item: Pending) => sent.some((attachment) => attachment.id === item.att.id);
  const waiting = pendingByKey.value[key] ?? [];
  for (const { preview } of waiting.filter(isSent)) {
    if (preview) {
      URL.revokeObjectURL(preview);
    }
  }

  if (waiting.some(isSent)) {
    pendingByKey.value = { ...pendingByKey.value, [key]: waiting.filter((item) => !isSent(item)) };
  }
}

const isAttachment = (value: unknown): value is Pending =>
  !!value && typeof value === 'object' && typeof (value as Pending).att?.id === 'string' && typeof (value as Pending).att?.name === 'string';

// A pane that moves takes its files, also to another window, where only the file, not its local picture, can go.
keepPerPane('attachments', {
  read: (paneId) => keyedOfPane(pendingByKey.peek(), paneId, (items) => items.map(({ att }) => ({ att }))),
  write: (paneId, saved) => {
    const given = keyedForPane(saved, paneId, (value) => (Array.isArray(value) && value.every(isAttachment) ? value : null));
    pendingByKey.value = { ...pendingByKey.peek(), ...given };
  }
});

// A closed pane's files are let go here. Not deleted: a pane moved to another place, or another window, still has them.
effect(() => {
  const open = new Set(openPanes.value.map((pane) => pane.paneId));
  const pending = pendingByKey.peek();
  const closedKeys = Object.keys(pending).filter((key) => open.size && !open.has(key.slice(0, key.indexOf(' '))));
  if (!closedKeys.length) {
    return;
  }

  for (const key of closedKeys) {
    for (const { preview } of pending[key]) {
      if (preview) {
        URL.revokeObjectURL(preview);
      }
    }
  }

  pendingByKey.value = Object.fromEntries(Object.entries(pending).filter(([key]) => !closedKeys.includes(key)));
});

const thumbs = new Map<string, Promise<string | null>>();
const resolvedThumbs = new Map<string, string | null>();

/** A picture already fetched for a sent message, so remounted bubbles do not flash a loading placeholder. */
export const cachedThumbOf = (id: string) => resolvedThumbs.get(id) ?? null;

/** A picture for a sent message, loaded once from the main process. */
export const thumbOf = (id: string) => {
  let thumbnail = thumbs.get(id);
  if (!thumbnail) {
    thumbnail = invokeAtPlace(placeOf(id), 'attachments:data', id).then((url) => {
      resolvedThumbs.set(id, url);

      return url;
    });
    thumbs.set(id, thumbnail);
  }

  return thumbnail;
};

export const sizeLabel = (bytes: number) => {
  if (bytes >= 1024 * 1024) {
    return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  }

  return bytes >= 1024 ? `${Math.round(bytes / 1024)} KB` : `${bytes} B`;
};
