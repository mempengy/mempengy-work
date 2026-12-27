import { type BodyProps, type ContribTab } from '../../../src/feature-api/renderer';
import { BrowserTab } from './BrowserTab';

/** The body of a browser tab in the right pane. */
export default function BrowserBody({ tab, open }: BodyProps<ContribTab>) {
  return <BrowserTab tab={tab} live={open} />;
}
