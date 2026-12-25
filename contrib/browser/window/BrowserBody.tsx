import type { BodyProps } from '../../../src/renderer/src/components/rightpane/tab-def';
import type { ContribTab } from '../../../src/renderer/src/tabs';
import { BrowserTab } from './BrowserTab';

/** The body of a browser tab in the right pane. */
export default function BrowserBody({ tab, open }: BodyProps<ContribTab>) {
  return <BrowserTab tab={tab} live={open} />;
}
