/** What the preview's stand-in agent plays for the browser: a demo run, and the tab state a real run would leave. */
import type { AgentEvent } from '@mempengy/shared/feature-api/shared';
import { stream } from '@mempengy/feature-api/renderer';
import { onBrowserEvent, workingTabs } from '../window/state';

type Steps = [number, AgentEvent][];

/** The agent reads a page and takes a screenshot of it, slowly enough to watch the live card. */
function playBrowse(threadId: string): Steps {
  const page =
    '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="200"><rect width="320" height="200" fill="#fff"/><text x="20" y="40" font-size="24" fill="#222">Pricing</text><rect x="20" y="60" width="200" height="10" fill="#ddd"/><rect x="20" y="80" width="260" height="10" fill="#ddd"/></svg>';
  const args = { url: 'https://acme.com/pricing' };

  return [
    [200, { type: 'run_start', threadId }],
    ...stream("I'll open the pricing page. "),
    [300, { type: 'tool_start', ns: [], call: { id: 'b1', name: 'browser_navigate', args } }],
    [3000, { type: 'tool_end', ns: [], id: 'b1', name: 'browser_navigate', output: '[tab demo]\nNavigated.' }],
    ...stream('The page is up. Taking a picture of it. '),
    [300, { type: 'tool_start', ns: [], call: { id: 'b2', name: 'browser_screenshot', args: {} } }],
    [
      4000,
      {
        type: 'tool_end',
        ns: [],
        id: 'b2',
        name: 'browser_screenshot',
        output: '[tab demo]\nScreenshot.',
        image: `data:image/svg+xml,${encodeURIComponent(page)}`
      }
    ],
    ...stream('Acme charges $18 per seat.'),
    [200, { type: 'run_end', threadId, reason: 'done' }]
  ];
}

export const browserDemos: [RegExp, (threadId: string) => Steps][] = [[/\bbrowse demo\b/i, playBrowse]];

/** As the browser would say: a tab is worked in from its first call until the run ends. */
export function followDemoBrowser(threadId: string, event: AgentEvent) {
  const isStart = event.type === 'tool_start' && event.call.name === 'browser_navigate';
  if (!isStart && !(event.type === 'run_end' && workingTabs.value[threadId])) {
    return;
  }

  onBrowserEvent({
    type: isStart ? 'working' : 'idle',
    id: 'demo',
    threadId,
    url: 'https://acme.com/pricing',
    title: 'Acme pricing',
    loading: false,
    canBack: false,
    canForward: false,
    busy: isStart,
    controlled: false
  });
}
