/** Chats where the user chose to keep network access on for shell commands. Lasts until the app quits. */
const allowed = new Set<string>()

export const allowChatNetwork = (threadId: string) => void allowed.add(threadId)
export const chatNetworkAllowed = (threadId: string | undefined) => !!threadId && allowed.has(threadId)
