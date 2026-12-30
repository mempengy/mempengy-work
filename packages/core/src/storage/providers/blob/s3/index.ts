import { randomUUID } from 'node:crypto';
import type { S3Client } from '@aws-sdk/client-s3';
import type { BlobMeta, BlobProvider, BlobRecord, BlobStore } from '../../../contracts/blob';

const BLOB_KEY = /^[0-9a-f-]{36}$/;
/** The most keys one `DeleteObjects` call takes. */
const DELETE_BATCH = 1000;

function validateNamespace(namespace: string): string {
  const cleaned = namespace.trim();
  if (!/^[a-z0-9:_-]+$/i.test(cleaned)) {
    throw new Error(`Invalid blob namespace: "${namespace}"`);
  }

  return cleaned.replaceAll(':', '-');
}

/** What a missing object looks like, from S3 or from a store that answers like it. */
function isMissing(error: unknown): boolean {
  const { name, $metadata } = (error ?? {}) as { name?: string; $metadata?: { httpStatusCode?: number } };

  return name === 'NoSuchKey' || name === 'NotFound' || $metadata?.httpStatusCode === 404;
}

/**
 * A BlobStore in an S3-compatible bucket (S3, GCS through its S3 interface, MinIO, R2). Each object holds its bytes, and its record
 * travels with it as the object's own metadata, so a lookup of the record is one request and nothing is kept beside the bucket.
 * Keys are random, as in the other stores: the same bytes saved twice are two objects, so that a user's deletion and a user's quota never
 * depend on what someone else saved.
 */
export class S3BlobStore implements BlobStore {
  constructor(
    private readonly client: S3Client,
    private readonly bucket: string,
    private readonly prefix: string
  ) {}

  private objectKey(blobKey: string): string {
    return `${this.prefix}${blobKey}`;
  }

  scope(namespace: string): BlobStore {
    return new S3BlobStore(this.client, this.bucket, `${this.prefix}${validateNamespace(namespace)}/`);
  }

  async put(bytes: Uint8Array, meta: BlobMeta): Promise<string> {
    const { PutObjectCommand } = await import('@aws-sdk/client-s3');
    const key = randomUUID();
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: this.objectKey(key),
        Body: bytes,
        ContentType: meta.contentType,
        ContentLength: bytes.byteLength,
        // Object metadata is ASCII, so the name is encoded.
        Metadata: { 'owner-id': encodeURIComponent(meta.ownerId), ...(meta.filename ? { filename: encodeURIComponent(meta.filename) } : {}) }
      })
    );

    return key;
  }

  async get(blobKey: string): Promise<Uint8Array | null> {
    if (!BLOB_KEY.test(blobKey)) {
      return null;
    }

    const { GetObjectCommand } = await import('@aws-sdk/client-s3');
    try {
      const response = await this.client.send(new GetObjectCommand({ Bucket: this.bucket, Key: this.objectKey(blobKey) }));

      return (await response.Body?.transformToByteArray()) ?? null;
    } catch (error) {
      if (isMissing(error)) {
        return null;
      }

      throw error;
    }
  }

  async stream(blobKey: string): Promise<ReadableStream<Uint8Array> | null> {
    if (!BLOB_KEY.test(blobKey)) {
      return null;
    }

    const { GetObjectCommand } = await import('@aws-sdk/client-s3');
    try {
      const response = await this.client.send(new GetObjectCommand({ Bucket: this.bucket, Key: this.objectKey(blobKey) }));

      return (response.Body?.transformToWebStream() as ReadableStream<Uint8Array> | undefined) ?? null;
    } catch (error) {
      if (isMissing(error)) {
        return null;
      }

      throw error;
    }
  }

  async meta(blobKey: string): Promise<BlobRecord | null> {
    if (!BLOB_KEY.test(blobKey)) {
      return null;
    }

    const { HeadObjectCommand } = await import('@aws-sdk/client-s3');
    try {
      const head = await this.client.send(new HeadObjectCommand({ Bucket: this.bucket, Key: this.objectKey(blobKey) }));
      const stored = head.Metadata ?? {};

      return {
        key: blobKey,
        ownerId: decodeURIComponent(stored['owner-id'] ?? ''),
        contentType: head.ContentType ?? 'application/octet-stream',
        ...(stored.filename ? { filename: decodeURIComponent(stored.filename) } : {}),
        size: head.ContentLength ?? 0,
        createdAt: head.LastModified?.getTime() ?? 0
      };
    } catch (error) {
      if (isMissing(error)) {
        return null;
      }

      throw error;
    }
  }

  async delete(blobKey: string): Promise<void> {
    if (!BLOB_KEY.test(blobKey)) {
      return;
    }

    const { DeleteObjectCommand } = await import('@aws-sdk/client-s3');
    await this.client.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: this.objectKey(blobKey) }));
  }

  /** Every object under this store's prefix, a page at a time. */
  private async *objects(): AsyncGenerator<{ Key: string; Size: number }> {
    const { ListObjectsV2Command } = await import('@aws-sdk/client-s3');
    let token: string | undefined;
    do {
      const page = await this.client.send(new ListObjectsV2Command({ Bucket: this.bucket, Prefix: this.prefix, ContinuationToken: token }));
      for (const object of page.Contents ?? []) {
        if (object.Key) {
          yield { Key: object.Key, Size: object.Size ?? 0 };
        }
      }

      token = page.IsTruncated ? page.NextContinuationToken : undefined;
    } while (token);
  }

  async size(): Promise<number> {
    let total = 0;
    for await (const object of this.objects()) {
      total += object.Size;
    }

    return total;
  }

  async clear(): Promise<void> {
    const { DeleteObjectsCommand } = await import('@aws-sdk/client-s3');
    let batch: { Key: string }[] = [];
    const flush = async () => {
      if (batch.length) {
        await this.client.send(new DeleteObjectsCommand({ Bucket: this.bucket, Delete: { Objects: batch, Quiet: true } }));
        batch = [];
      }
    };

    for await (const object of this.objects()) {
      batch.push({ Key: object.Key });
      if (batch.length >= DELETE_BATCH) {
        await flush();
      }
    }

    await flush();
  }
}

export interface S3Location {
  bucket: string;
  prefix: string;
  endpoint?: string;
  region: string;
  forcePathStyle: boolean;
}

/**
 * `s3://bucket/optional/prefix?endpoint=https://minio.internal:9000&region=eu-west-1&pathStyle=1`. The credentials are not in the address:
 * the AWS SDK finds them from the environment (`AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY`), a profile, or the machine's role.
 */
export function parseS3Url(url: string): S3Location {
  const parsed = new URL(url);
  if (parsed.protocol !== 's3:' || !parsed.hostname) {
    throw new Error('A blob address for S3 looks like s3://bucket/prefix');
  }

  const prefix = parsed.pathname.replace(/^\/+|\/+$/g, '');
  const endpoint = parsed.searchParams.get('endpoint') ?? undefined;

  return {
    bucket: parsed.hostname,
    prefix: prefix ? `${prefix}/` : '',
    ...(endpoint ? { endpoint } : {}),
    region: parsed.searchParams.get('region') ?? 'us-east-1',
    // A self-hosted store usually has no wildcard DNS for its buckets.
    forcePathStyle: parsed.searchParams.get('pathStyle') === '1' || (endpoint !== undefined && parsed.searchParams.get('pathStyle') !== '0')
  };
}

export class S3BlobProvider implements BlobProvider {
  readonly id = 's3';
  readonly schemes = ['s3:'] as const;

  async open(url: string): Promise<BlobStore> {
    const location = parseS3Url(url);
    const { S3Client } = await import('@aws-sdk/client-s3');
    const client = new S3Client({
      region: location.region,
      ...(location.endpoint ? { endpoint: location.endpoint } : {}),
      forcePathStyle: location.forcePathStyle,
      // Stores that are not AWS reject the checksum headers the SDK adds by default.
      requestChecksumCalculation: 'WHEN_REQUIRED',
      responseChecksumValidation: 'WHEN_REQUIRED'
    });

    return new S3BlobStore(client, location.bucket, location.prefix);
  }
}
