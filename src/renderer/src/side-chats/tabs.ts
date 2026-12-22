import { MessageSquare } from 'lucide-preact'
import type { TabInfoSlice } from '@/components/rightpane/tab-def'

export const sideChatTabInfo: TabInfoSlice<'sideChats' | 'sideChat'> = {
  sideChats: { meta: () => ({ icon: MessageSquare, fallback: 'Side chats' }), label: () => 'Side chats', busy: (_, run) => run.fileToolRunning() },
  sideChat: { meta: () => ({ icon: MessageSquare, fallback: 'Side chat' }), label: (t) => t.title ?? 'Side chat', busy: (_, run) => run.fileToolRunning() }
}
