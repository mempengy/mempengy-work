import type { TabBodySlice } from '@/components/rightpane/tab-def';
import { TraceView } from './TraceView';

export const subagentTabBodies: TabBodySlice<'trace'> = {
  trace: ({ tab }) => <TraceView callId={tab.id} />
};
