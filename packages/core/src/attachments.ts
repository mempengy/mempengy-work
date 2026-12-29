import { extractText, kindOf } from './agent/documents/documents';
import type { AttachmentData } from './data/types';
import { classify, MAX_PER_MESSAGE, type Attachment } from '@mempengy/shared/attachments';
import { errorMessage } from '@mempengy/shared/errors';

const DOC_CHARS = 50_000;
const ID = /^[0-9a-f-]{36}$/;

/** Attached files are kept with the owner's data, never in the workspace. */
export class AttachmentStore {
  constructor(private readonly files: AttachmentData) {}

  async add(name: string, mime: string, bytes: Uint8Array): Promise<Attachment> {
    const name1 = name.replace(/[\\/]/g, '_').slice(0, 120) || 'file';
    const verdict = classify(name1, mime, bytes.byteLength, bytes.subarray(0, 8000));
    if (!verdict.ok) {
      throw new Error(verdict.reason);
    }

    const id = await this.files.add(name1, verdict.mime, bytes);

    return { id, name: name1, kind: verdict.kind, mime: verdict.mime, size: bytes.byteLength };
  }

  /** Metadata as stored, so a message can only reference files this store made. */
  async get(id: string): Promise<Attachment | undefined> {
    if (!ID.test(id)) {
      return undefined;
    }

    const record = await this.files.meta(id);
    if (!record) {
      return undefined;
    }

    const { name, mime, size } = record;
    const verdict = classify(name, mime, size, new Uint8Array(0));
    if (!verdict.ok) {
      return undefined;
    }

    return { id: record.id, name, kind: verdict.kind, mime, size };
  }

  async bytes(id: string): Promise<Buffer | undefined> {
    if (!ID.test(id)) {
      return undefined;
    }

    const data = await this.files.bytes(id);

    return data ? Buffer.from(data.buffer, data.byteOffset, data.byteLength) : undefined;
  }

  async dataUrl(id: string): Promise<string | undefined> {
    const attachment = await this.get(id);
    const bytes = attachment ? await this.bytes(id) : undefined;

    return attachment && bytes ? `data:${attachment.mime};base64,${bytes.toString('base64')}` : undefined;
  }

  async remove(id: string): Promise<void> {
    if (!ID.test(id)) {
      return;
    }

    await this.files.remove(id);
  }

  /** Check the ids a message claims, and return the stored metadata. */
  async resolve(atts: Attachment[]): Promise<Attachment[]> {
    const out = await Promise.all(atts.slice(0, MAX_PER_MESSAGE).map((attachment) => this.get(attachment.id)));

    return out.filter((attachment): attachment is Attachment => !!attachment);
  }

  /** The message as the model sees it: the question, then each text file inline, then the pictures. */
  async content(text: string, atts: Attachment[]): Promise<string | unknown[]> {
    if (!atts.length) {
      return text;
    }

    const parts: unknown[] = [];
    if (text.trim()) {
      parts.push({ type: 'text', text });
    }

    for (const attachment of atts.filter((attachment) => attachment.kind === 'text')) {
      const data = await this.bytes(attachment.id);
      parts.push({
        type: 'text',
        text: `<attached_file name="${attachment.name.replace(/"/g, "'")}">\n${data?.toString('utf8') ?? ''}\n</attached_file>`
      });
    }

    for (const attachment of atts.filter((attachment) => attachment.kind === 'document')) {
      const name = attachment.name.replace(/"/g, "'");
      let body: string;
      try {
        const kind = kindOf(attachment.name);
        const data = await this.bytes(attachment.id);
        body = kind ? await extractText(data ?? Buffer.alloc(0), kind) : '(unsupported file)';
      } catch (e) {
        body = `(Could not read this file: ${errorMessage(e)})`;
      }

      if (body.length > DOC_CHARS) {
        body = `${body.slice(0, DOC_CHARS)}\n[Cut at ${DOC_CHARS} characters. Save the file in the workspace and read the rest with read_document.]`;
      }

      parts.push({ type: 'text', text: `<attached_file name="${name}">\n${body}\n</attached_file>` });
    }

    for (const attachment of atts.filter((attachment) => attachment.kind === 'image')) {
      const url = await this.dataUrl(attachment.id);
      parts.push({ type: 'image_url', image_url: { url } });
    }

    if (!parts.length) {
      parts.push({ type: 'text', text: '(attachment)' });
    }

    return parts;
  }
}
