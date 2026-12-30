/** The control plane's files must outlive its disposable local directory. */
export function remoteBlobProblem(url: string | undefined): string | null {
  if (!url?.trim()) {
    return 'Set PENGY_BLOB_URL to an S3-compatible store (s3://bucket/prefix).';
  }

  try {
    const parsed = new URL(url);
    if (parsed.protocol === 's3:' && parsed.hostname && !parsed.username && !parsed.password) {
      return null;
    }
  } catch {
    // Report the same safe message for malformed addresses and unsupported providers.
  }

  return 'PENGY_BLOB_URL must be an S3-compatible store (s3://bucket/prefix), without credentials in the address.';
}
