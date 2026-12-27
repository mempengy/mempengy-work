import type { TabBodySlice } from '@/components/rightpane/tab-def';
import { SideChatsList } from './SideChatsList';
import { SideChatPane } from './SideChatPane';

export const sideChatTabBodies: TabBodySlice<'sideChats' | 'sideChat'> = {
  sideChats: ({ threadId }) => (threadId ? <SideChatsList parentId={threadId} /> : null),
  sideChat: ({ tab, threadId }) => (threadId ? <SideChatPane parentId={threadId} threadId={tab.id} /> : null)
};
