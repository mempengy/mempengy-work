// Why a container's process ended, for whoever looks at it afterwards.
export const EXIT = {
  /** Told to stop, and everything it had was saved. */
  stopped: 0,
  /** A newer container has the user: nothing was saved. */
  replaced: 10,
  /** No server could be reached for too long, with nothing running. */
  orphaned: 11,
  /** The join token was not taken. */
  refused: 12,
  /** The image and the server do not speak the same protocol. */
  version: 13,
  failed: 14,
  /** Told to stop, but some work could not be saved. */
  unsaved: 15
} as const;
export type ExitCode = (typeof EXIT)[keyof typeof EXIT];
