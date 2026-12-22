/** Which chats' shell commands may use the network, as the user decided while the app is running. Nothing here is saved. */
export class NetworkApprovals {
  /** Chats where the user chose to keep network access on. */
  private allowed = new Set<string>();

  /** The calls of each chat that were found to need the user's OK, by call id. */
  private held = new Map<string, Set<string>>();

  allow(threadId: string) {
    this.allowed.add(threadId);
  }

  isAllowed(threadId: string | undefined): boolean {
    return !!threadId && this.allowed.has(threadId);
  }

  /**
   * Whether this call still needs the user's OK. A held call does even once its chat is allowed: the approval check runs again when
   * the run resumes, and must pick the same calls as before, or the user's decisions no longer line up with them.
   */
  needsApproval(threadId: string | undefined, callId: string | undefined): boolean {
    return !this.isAllowed(threadId) || (!!callId && !!this.held.get(threadId!)?.has(callId));
  }

  /** Remembers that the approval check found this call to need the user's OK. */
  hold(threadId: string | undefined, callId: string | undefined) {
    if (!threadId || !callId) {
      return;
    }

    const calls = this.held.get(threadId) ?? new Set<string>();
    calls.add(callId);
    this.held.set(threadId, calls);
  }

  /** The chat was deleted. */
  forget(threadId: string) {
    this.allowed.delete(threadId);
    this.held.delete(threadId);
  }
}
