import type { TabBodySlice } from '@/components/rightpane/tab-def';
import { ExpertTrace } from './components/ExpertTrace';
import { ExpertsList } from './components/ExpertsList';

export const huddleTabBodies: TabBodySlice<'facilitatorLog' | 'expertLog' | 'experts'> = {
  facilitatorLog: () => <ExpertTrace />,
  expertLog: ({ tab }) => <ExpertTrace memberId={tab.id} />,
  experts: () => <ExpertsList />
};
