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

/** Storage backend for binary objects (Office files, attachments, exports, feature media). */
export interface BlobStore {
  put(bytes: Uint8Array, meta: BlobMeta): Promise<string>;
  get(blobKey: string): Promise<Uint8Array | null>;
  stream(blobKey: string): Promise<ReadableStream<Uint8Array> | null>;
  meta(blobKey: string): Promise<BlobRecord | null>;
  delete(blobKey: string): Promise<void>;
  /** Total size in bytes of all objects stored in this store or scope. */
  size(): Promise<number>;
  /** Deletes all objects stored in this store or scope. */
  clear(): Promise<void>;
  /** Returns a namespaced view of this store (e.g. `'blobs'`, `'attachments'`, `'contrib:visuals'`). */
  scope(namespace: string): BlobStore;
}

export interface BlobOpenOptions {
  /** Fallback local directory when opening the default blob provider without an explicit URL. */
  defaultDir?: string;
}

/** Pluggable blob storage provider registered inside `src/main/storage/providers/`. */
export interface BlobProvider {
  readonly id: string;
  readonly schemes: readonly string[];
  open(url: string, options?: BlobOpenOptions): Promise<BlobStore>;
}
