// Attached files, in blob storage.
import { currentOwnerId } from '../../ownership';
import type { BlobStore } from '../../storage';
import type { AttachmentData, StoredAttachment } from '../types';

export class DatabaseAttachments implements AttachmentData {
  constructor(private readonly blobs: BlobStore) {}

  add(name: string, mime: string, bytes: Uint8Array): Promise<string> {
    return this.blobs.put(bytes, { ownerId: currentOwnerId(), contentType: mime, filename: name });
  }

  async meta(id: string): Promise<StoredAttachment | null> {
    const record = await this.blobs.meta(id);

    return record ? { id: record.key, name: record.filename ?? 'file', mime: record.contentType, size: record.size } : null;
  }

  bytes(id: string): Promise<Uint8Array | null> {
    return this.blobs.get(id);
  }

  async remove(id: string): Promise<void> {
    await this.blobs.delete(id);
  }
}
