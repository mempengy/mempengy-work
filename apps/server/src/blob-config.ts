/** Validates `PENGY_BLOB_URL`. Multi-replica control planes require remote S3 storage; single-replica servers may also use `file://` or omit it. */
export function remoteBlobProblem(url: string | undefined, options: { isMultiReplica?: boolean } = {}): string | null {
  const isMultiReplica = options.isMultiReplica ?? true;
  if (!url?.trim()) {
    return isMultiReplica ? 'Set PENGY_BLOB_URL to an S3-compatible store (s3://bucket/prefix).' : null;
  }

  try {
    const parsed = new URL(url);
    if (parsed.username || parsed.password) {
      return 'PENGY_BLOB_URL must not contain credentials in the address.';
    }

    if (parsed.protocol === 's3:' && parsed.hostname) {
      return null;
    }

    if (!isMultiReplica && parsed.protocol === 'file:' && parsed.pathname) {
      return null;
    }
  } catch {
    // Report the same safe message for malformed addresses and unsupported providers.
  }

  return isMultiReplica
    ? 'PENGY_BLOB_URL must be an S3-compatible store (s3://bucket/prefix), without credentials in the address.'
    : 'PENGY_BLOB_URL must be an S3-compatible store (s3://bucket/prefix) or local path (file:///path), without credentials in the address.';
}
