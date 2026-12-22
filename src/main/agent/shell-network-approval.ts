/** Chats where the user chose to keep network access on for shell commands. Lasts until the app quits. */
const allowed = new Set<string>();
/**
 * Calls that had to ask for the network. The approval check runs again when the run resumes, and it must pick the same
 * calls as before, even if the user has just allowed the chat, or the decisions no longer line up with them.
 */
const asked = new Set<string>();

export const allowChatNetwork = (threadId: string) => void allowed.add(threadId);
export const chatNetworkAllowed = (threadId: string | undefined) => !!threadId && allowed.has(threadId);

/** Whether the approval check must treat this call's network request as not yet allowed. */
export function callNeedsNetworkOk(threadId: string | undefined, callId: string | undefined): boolean {
  const key = `${threadId}\n${callId}`;
  if (callId && asked.has(key)) {
    return true;
  }

  if (chatNetworkAllowed(threadId)) {
    return false;
  }

  if (callId) {
    asked.add(key);
  }

  return true;
}
