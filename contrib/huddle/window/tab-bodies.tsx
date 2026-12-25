import type { BodyProps, ContribTab } from '../../../src/feature-api/renderer';
import { ExpertTrace } from './components/ExpertTrace';
import { ExpertsList } from './components/ExpertsList';

export const FacilitatorTab = () => <ExpertTrace />;
export const ExpertTab = ({ tab }: BodyProps<ContribTab>) => <ExpertTrace memberId={tab.id} />;
export const ExpertsTab = () => <ExpertsList />;
