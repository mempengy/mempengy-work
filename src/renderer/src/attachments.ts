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
const keyOf = () => activeId.value ?? '__draft__';

export const pending = computed(() => pendingByKey.value[keyOf()] ?? []);

/** Read files the user picked, dropped or pasted, and hand them to the main process. Problems go to the notice bar. */
export async function addFiles(files: File[]) {
  for (const f of files) {
    if (pending.value.length >= MAX_PER_MESSAGE) {
      notice.value = copy.app.tooManyFiles(MAX_PER_MESSAGE);
      break;
    }

    try {
      const bytes = new Uint8Array(await f.arrayBuffer());
      const v = classify(f.name, f.type, bytes.byteLength, bytes.subarray(0, 8000));
      if (!v.ok) {
        notice.value = v.reason;
        continue;
      }

      const att = await api.attachments.add(f.name || 'pasted-image.png', f.type, bytes);
      const k = keyOf();
      const cur = pendingByKey.value[k] ?? [];
      pendingByKey.value = { ...pendingByKey.value, [k]: [...cur, { att, preview: att.kind === 'image' ? URL.createObjectURL(f) : undefined }] };
    } catch (e) {
      notice.value = ipcErrorMessage(e);
    }
  }
}

export function removePending(id: string) {
  const k = keyOf();
  const cur = pendingByKey.value[k] ?? [];
  const p = cur.find((x) => x.att.id === id);
  if (p?.preview) {
    URL.revokeObjectURL(p.preview);
  }

  pendingByKey.value = { ...pendingByKey.value, [k]: cur.filter((x) => x.att.id !== id) };
  void api.attachments.remove(id);
}

/** After sending, the files belong to the message: forget them here without deleting them. */
export function releasePending(key?: string) {
  const k = key ?? keyOf();
  const cur = pendingByKey.value[k] ?? [];
  for (const p of cur) {
    if (p.preview) {
      URL.revokeObjectURL(p.preview);
    }
  }

  if (cur.length) {
    pendingByKey.value = { ...pendingByKey.value, [k]: [] };
  }
}

const thumbs = new Map<string, Promise<string | null>>();

/** A picture for a sent message, loaded once from the main process. */
export const thumbOf = (id: string) => {
  let t = thumbs.get(id);
  if (!t) {
    thumbs.set(id, (t = api.attachments.data(id)));
  }

  return t;
};

export const sizeLabel = (n: number) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : n >= 1024 ? `${Math.round(n / 1024)} KB` : `${n} B`);
