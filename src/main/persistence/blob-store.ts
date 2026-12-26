export interface BlobMeta {
  contentType: string;
  ownerId: string;
  filename?: string;
}

export interface BlobRecord extends BlobMeta {
  key: string;
  size: number;
  createdAt: number;
}

/** Storage backend for large binary objects (Office files, attachments, exports). */
export interface BlobStore {
  put(data: Uint8Array, meta: BlobMeta): Promise<string>;
  get(blobKey: string): Promise<Uint8Array | null>;
  meta(blobKey: string): Promise<BlobRecord | null>;
  delete(blobKey: string): Promise<void>;
}
