import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { extractText, kindOf } from './agent/documents/documents';
import { classify, MAX_PER_MESSAGE, type Attachment } from '../shared/attachments';
import { errorMessage } from '../shared/errors';

const DOC_CHARS = 50_000;
const ID = /^[0-9a-f-]{36}$/;

/** Attached files live in app data, never in the workspace. Each has a bytes file and a small metadata file. */
export class AttachmentStore {
  constructor(private dir: string) {
    mkdirSync(dir, { recursive: true });
  }

  add(name: string, mime: string, bytes: Uint8Array): Attachment {
    const name1 = name.replace(/[\\/]/g, '_').slice(0, 120) || 'file';
    const verdict = classify(name1, mime, bytes.byteLength, bytes.subarray(0, 8000));
    if (!verdict.ok) {
      throw new Error(verdict.reason);
    }

    const att: Attachment = { id: randomUUID(), name: name1, kind: verdict.kind, mime: verdict.mime, size: bytes.byteLength };
    writeFileSync(join(this.dir, att.id), bytes);
    writeFileSync(join(this.dir, `${att.id}.json`), JSON.stringify(att));

    return att;
  }

  /** Metadata from disk, so a message can only reference files this store made. */
  get(id: string): Attachment | undefined {
    if (!ID.test(id) || !existsSync(join(this.dir, `${id}.json`))) {
      return undefined;
    }

    try {
      return JSON.parse(readFileSync(join(this.dir, `${id}.json`), 'utf8'));
    } catch {
      return undefined;
    }
  }

  bytes(id: string): Buffer | undefined {
    return this.get(id) ? readFileSync(join(this.dir, id)) : undefined;
  }

  dataUrl(id: string): string | undefined {
    const attachment = this.get(id);
    const bytes = attachment && this.bytes(id);

    return attachment && bytes ? `data:${attachment.mime};base64,${bytes.toString('base64')}` : undefined;
  }

  remove(id: string) {
    if (!ID.test(id)) {
      return;
    }

    rmSync(join(this.dir, id), { force: true });
    rmSync(join(this.dir, `${id}.json`), { force: true });
  }

  /** Check the ids a message claims, and return the stored metadata. */
  resolve(atts: Attachment[]): Attachment[] {
    const out = atts.slice(0, MAX_PER_MESSAGE).map((attachment) => this.get(attachment.id));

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
      parts.push({
        type: 'text',
        text: `<attached_file name="${attachment.name.replace(/"/g, "'")}">\n${this.bytes(attachment.id)?.toString('utf8') ?? ''}\n</attached_file>`
      });
    }

    for (const attachment of atts.filter((attachment) => attachment.kind === 'document')) {
      const name = attachment.name.replace(/"/g, "'");
      let body: string;
      try {
        const kind = kindOf(attachment.name);
        body = kind ? await extractText(this.bytes(attachment.id) ?? Buffer.alloc(0), kind) : '(unsupported file)';
      } catch (e) {
        body = `(Could not read this file: ${errorMessage(e)})`;
      }

      if (body.length > DOC_CHARS) {
        body = `${body.slice(0, DOC_CHARS)}\n[Cut at ${DOC_CHARS} characters. Save the file in the workspace and read the rest with read_document.]`;
      }

      parts.push({ type: 'text', text: `<attached_file name="${name}">\n${body}\n</attached_file>` });
    }

    for (const attachment of atts.filter((attachment) => attachment.kind === 'image')) {
      parts.push({ type: 'image_url', image_url: { url: this.dataUrl(attachment.id) } });
    }

    if (!parts.length) {
      parts.push({ type: 'text', text: '(attachment)' });
    }

    return parts;
  }
}
