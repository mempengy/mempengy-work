import { usePaneId } from '@/pane-context';
import { Globe } from 'lucide-preact';
import { useRef } from 'preact/hooks';
import { browserInfo, browserLabel, showBrowserTab, workingTabs } from '@/browser';
import { isPaneShown } from '@/layout';
import { layoutOf } from '@/tabs';
import { frameKey, lastFrames } from '@/state/previews';
import { tabOf } from '../../../../shared/browser';
import type { Block } from '../../../../shared/transcript';
import { copy } from '../../../../themes/active';
import { PreviewCard } from './PreviewCard';
import { toolMeta } from './tool-words';
import { useLiveStream } from './use-live-stream';

/** The browser tab the agent works in: live while it does, and its last view afterwards. */

function labelOf(threadId: string, tabId: string): string {
  const open = layoutOf(threadId).open.find((entry) => entry.kind === 'browser' && entry.id === tabId);

  return browserLabel(browserInfo.value[tabId] ?? (open as { url?: string; title?: string } | undefined) ?? {});
}

/** What the newest browser call is doing, and the newest screenshot of the tab. */
function readBlocks(blocks: Block[], tabId: string) {
  const calls = blocks.filter((block) => block.kind === 'tool').filter((block) => block.name.startsWith('browser_'));
  const last = calls[calls.length - 1];

  return {
    doing: last ? toolMeta(last.name, last.args, last.state === 'running' || last.state === 'waiting').label : '',
    screenshot: [...calls].reverse().find((block) => !!block.image && tabOf(block.output) === tabId)?.image
  };
}

/** The tab, when the right pane already shows it, so the card does not show the page twice. */
const isInPane = (threadId: string, tabId: string, paneId: string | undefined) =>
  isPaneShown(threadId, paneId) && layoutOf(threadId, paneId).active === `browser:${tabId}`;

function LiveCard({ threadId, tabId, blocks }: { threadId: string; tabId: string; blocks: Block[] }) {
  const card = useRef<HTMLDivElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const isShownBeside = isInPane(threadId, tabId, usePaneId());
  const hasFrame = useLiveStream(card, video, threadId, isShownBeside ? undefined : { kind: 'tab', tabId });
  const { doing, screenshot } = readBlocks(blocks, tabId);
  const still = hasFrame ? undefined : (lastFrames.value[frameKey(threadId, tabId)] ?? screenshot);
  const title = labelOf(threadId, tabId);

  return (
    <PreviewCard
      cardRef={card}
      picture={
        !isShownBeside && (
          <>
            <video ref={video} muted playsInline aria-label={copy.chat.browser.preview(title)} class="h-full w-full object-contain" />
            {still && <img src={still} alt="" class="absolute inset-0 h-full w-full bg-muted object-contain" />}
            {!still && !hasFrame && <Globe size={24} class="absolute text-muted-foreground" />}
          </>
        )
      }
      icon={<Globe size={16} class="shrink-0" />}
      title={title}
      detail={browserInfo.value[tabId]?.controlled ? copy.chat.browser.takenOver : doing}
      open={{ label: copy.chat.browser.openTab, onClick: () => showBrowserTab(threadId, tabId) }}
    />
  );
}

/** At the end of the conversation while this chat's agent works in a tab. */
export function BrowserCard({ threadId, blocks }: { threadId: string | null; blocks: Block[] }) {
  const tabId = threadId ? workingTabs.value[threadId] : undefined;
  if (!threadId || !tabId) {
    return null;
  }

  return <LiveCard key={tabId} threadId={threadId} tabId={tabId} blocks={blocks} />;
}

/** What stays in the conversation where the agent worked in a tab. */
export function LastTabCard({ threadId, tabId, image }: { threadId: string; tabId: string; image?: string }) {
  const still = lastFrames.value[frameKey(threadId, tabId)] ?? image;
  const title = labelOf(threadId, tabId);

  return (
    <PreviewCard
      picture={still && <img src={still} alt={copy.chat.browser.preview(title)} class="h-full w-full object-contain" />}
      icon={<Globe size={16} class="shrink-0" />}
      title={title}
      detail={copy.chat.preview.lastView}
      open={{ label: copy.chat.browser.openTab, onClick: () => showBrowserTab(threadId, tabId) }}
    />
  );
}
