import { copy } from '@mempengy/themes/active';

// What can be attached to a message. Images go to the model as pictures, text files are inlined as text.
export interface Attachment {
  id: string;
  name: string;
  kind: 'image' | 'text' | 'document';
  mime: string;
  size: number;
}

export const MAX_IMAGE = 8 * 1024 * 1024;
export const MAX_TEXT = 200 * 1024;
export const MAX_DOCUMENT = 30 * 1024 * 1024;
export const MAX_PER_MESSAGE = 6;

const DOC_EXT: Record<string, string> = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation'
};

export const documentMime = (name: string): string | null => DOC_EXT[name.split('.').pop()?.toLowerCase() ?? ''] ?? null;

const IMAGE = /^image\/(png|jpe?g|gif|webp)$/;
const IMAGE_EXT: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' };

export const imageMime = (name: string, mime: string): string | null =>
  IMAGE.test(mime) ? mime : (IMAGE_EXT[name.split('.').pop()?.toLowerCase() ?? ''] ?? null);

export type Verdict = { ok: true; kind: Attachment['kind']; mime: string } | { ok: false; reason: string };

/** Decide what a dropped file is from its name, type and first bytes. */
export function classify(name: string, mime: string, size: number, head: Uint8Array): Verdict {
  const img = imageMime(name, mime);
  if (img) {
    return size > MAX_IMAGE
      ? { ok: false, reason: copy.system.attachments.imageTooLarge(name, MAX_IMAGE / 1024 / 1024) }
      : { ok: true, kind: 'image', mime: img };
  }

  const doc = documentMime(name);
  if (doc) {
    return size > MAX_DOCUMENT
      ? { ok: false, reason: copy.system.attachments.documentTooLarge(name, MAX_DOCUMENT / 1024 / 1024) }
      : { ok: true, kind: 'document', mime: doc };
  }

  if (head.includes(0)) {
    return { ok: false, reason: copy.system.attachments.binary(name) };
  }

  if (size > MAX_TEXT) {
    return { ok: false, reason: copy.system.attachments.textTooLarge(name, MAX_TEXT / 1024) };
  }

  return { ok: true, kind: 'text', mime: mime || 'text/plain' };
}
