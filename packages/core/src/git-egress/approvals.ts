/** Which of a user's git credentials each chat may use. Asked once per chat; a credential the person marked "don't ask" needs no entry. */
export class GitApprovals {
  private readonly approved = new Map<string, Set<string>>();

  allow(chatId: string, credentialId: string): void {
    const set = this.approved.get(chatId) ?? new Set<string>();
    set.add(credentialId);
    this.approved.set(chatId, set);
  }

  isAllowed(chatId: string | undefined, credentialId: string): boolean {
    return !!chatId && !!this.approved.get(chatId)?.has(credentialId);
  }

  /** The chat is over, or its credential was removed. */
  forget(chatId: string): void {
    this.approved.delete(chatId);
  }

  forgetCredential(credentialId: string): void {
    for (const set of this.approved.values()) {
      set.delete(credentialId);
    }
  }
}
