const MAX_RETURN_TO_LENGTH = 2000;

/**
 * Where to send the browser after sign-in. Only a path on this origin is allowed: a leading `//` or `/\` would name another host, and
 * control characters could split a header.
 */
export function sanitizeReturnTo(value: string | null | undefined): string {
  const isSafe = typeof value === 'string' && value.length <= MAX_RETURN_TO_LENGTH && /^\/(?![/\\])[^\u0000-\u001f\u007f\\]*$/.test(value);

  return isSafe ? value : '/';
}
