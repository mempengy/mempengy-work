import type { RefObject } from 'react';
import { usePaneId, isPaneShown, layoutOf, frameKey, lastFrames, PreviewCard, supportsNativeCapture, useLiveStream } from '@mempengy/feature-api/renderer';
import { Globe } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { browserFrames, browserInfo, browserLabel, showBrowserTab, workingTabs, BROWSER_TAB } from './state';
import { tabOf } from '@mempengy/shared/features/browser/common/tag';
import { type Block } from '@mempengy/shared/feature-api/shared';
import { copy as browserCopy } from '@mempengy/shared/features/browser/copy';
import { browserCallWords } from './words';

/** The browser tab the agent works in: live while it does, and its last view afterwards. */

function labelOf(threadId: string, tabId: string): string {
  const open = layoutOf(threadId).open.find((entry) => entry.kind === BROWSER_TAB && entry.id === tabId);

  return browserLabel(browserInfo.value[tabId] ?? (open as { url?: string; title?: string } | undefined) ?? {});
}

/** What the newest browser call is doing, and the newest screenshot of the tab. */
function readBlocks(blocks: Block[], tabId: string) {
  const calls = blocks.filter((block) => block.kind === 'tool').filter((block) => block.name.startsWith('browser_'));
  const last = calls[calls.length - 1];

  return {
    doing: last ? browserCallWords(last.name, last.args, last.state === 'running' || last.state === 'waiting') : '',
    screenshot: [...calls].reverse().find((block) => !!block.image && tabOf(block.output) === tabId)?.image
  };
}

/** The tab, when the right pane already shows it, so the card does not show the page twice. */
const isInPane = (threadId: string, tabId: string, paneId: string | undefined) =>
  isPaneShown(threadId, paneId) && layoutOf(threadId, paneId).active === `${BROWSER_TAB}:${tabId}`;

interface PreviewMediaProps {
  card: RefObject<HTMLDivElement | null>;
  threadId: string;
  tabId: string;
  title: string;
  fallback: string | undefined;
}

/** Electron desktop preview: streams the native WebContentsView via `getDisplayMedia`. */
function NativePreviewMedia({ card, threadId, tabId, title, fallback }: PreviewMediaProps) {
  const video = useRef<HTMLVideoElement>(null);
  const hasFrame = useLiveStream(card, video, threadId, { kind: 'tab', tabId });
  const still = hasFrame ? undefined : fallback;

  return (
    <>
      <video ref={video} muted playsInline aria-label={browserCopy.chatCard.preview(title)} className="h-full w-full object-contain" />
      {still && <img src={still} alt="" className="absolute inset-0 h-full w-full bg-muted object-contain" />}
      {!still && !hasFrame && <Globe size={24} className="absolute text-muted-foreground" />}
    </>
  );
}

/** Web / headless preview: displays CDP screencast frames pushed over the event stream and remembers the last frame. */
function LivestreamPreviewMedia({ threadId, tabId, title, fallback }: Omit<PreviewMediaProps, 'card'>) {
  const frameUrl = browserFrames.value[tabId]?.dataUrl ?? fallback;
  const latestFrame = useRef<string | undefined>(frameUrl);
  latestFrame.current = frameUrl;

  useEffect(() => {
    return () => {
      if (latestFrame.current) {
        lastFrames.value = { ...lastFrames.value, [frameKey(threadId, tabId)]: latestFrame.current };
      }
    };
  }, [threadId, tabId]);

  return frameUrl ? (
    <img src={frameUrl} alt={browserCopy.chatCard.preview(title)} className="h-full w-full bg-muted object-contain transition-opacity duration-150" />
  ) : (
    <Globe size={24} className="text-muted-foreground" />
  );
}

function BrowserPreviewMedia(props: PreviewMediaProps) {
  if (supportsNativeCapture(props.threadId)) {
    return <NativePreviewMedia {...props} />;
  }

  return <LivestreamPreviewMedia threadId={props.threadId} tabId={props.tabId} title={props.title} fallback={props.fallback} />;
}

function LiveCard({ threadId, tabId, blocks }: { threadId: string; tabId: string; blocks: Block[] }) {
  const card = useRef<HTMLDivElement>(null);
  const isShownBeside = isInPane(threadId, tabId, usePaneId());
  const { doing, screenshot } = readBlocks(blocks, tabId);
  const fallback = lastFrames.value[frameKey(threadId, tabId)] ?? screenshot;
  const title = labelOf(threadId, tabId);

  return (
    <PreviewCard
      cardRef={card}
      picture={!isShownBeside && <BrowserPreviewMedia card={card} threadId={threadId} tabId={tabId} title={title} fallback={fallback} />}
      icon={<Globe size={16} className="shrink-0" />}
      title={title}
      detail={browserInfo.value[tabId]?.controlled ? browserCopy.chatCard.takenOver : doing}
      open={{ label: browserCopy.chatCard.openTab, onClick: () => showBrowserTab(threadId, tabId) }}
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
      picture={still && <img src={still} alt={browserCopy.chatCard.preview(title)} className="h-full w-full object-contain" />}
      icon={<Globe size={16} className="shrink-0" />}
      title={title}
      detail={browserCopy.lastView}
      open={{ label: browserCopy.chatCard.openTab, onClick: () => showBrowserTab(threadId, tabId) }}
    />
  );
}
