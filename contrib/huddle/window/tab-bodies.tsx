import type { BodyProps } from '@/components/rightpane/tab-def';
import type { ContribTab } from '@/tabs';
import { ExpertTrace } from './components/ExpertTrace';
import { ExpertsList } from './components/ExpertsList';

export const FacilitatorTab = () => <ExpertTrace />;
export const ExpertTab = ({ tab }: BodyProps<ContribTab>) => <ExpertTrace memberId={tab.id} />;
export const ExpertsTab = () => <ExpertsList />;
