import { MessageSquare } from 'lucide-preact';
import type { TabInfoSlice } from '@/components/rightpane/tab-def';
import { copy } from '@mempengy/themes/active';

export const sideChatTabInfo: TabInfoSlice<'sideChats' | 'sideChat'> = {
  sideChats: {
    meta: () => ({ icon: MessageSquare, fallback: copy.pane.tabs.sideChats }),
    label: () => copy.pane.tabs.sideChats,
    busy: (_, run) => run.fileToolRunning()
  },
  sideChat: {
    meta: () => ({ icon: MessageSquare, fallback: copy.sideChats.one }),
    label: (tab) => tab.title ?? copy.sideChats.one,
    busy: (_, run) => run.fileToolRunning()
  }
};
