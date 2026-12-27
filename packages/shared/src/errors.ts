/** The message of whatever was thrown. Not everything thrown is an Error. */
export function errorMessage(e: unknown): string {
  if (typeof e === 'object' && e !== null && 'message' in e) {
    return String(e.message);
  }

  return String(e);
}
