import { Monitor } from 'lucide-preact';
import { useRef } from 'preact/hooks';
import { computerClient, computerSession } from '../../../src/renderer/src/state/computer';
import { frameKey, lastFrames } from '../../../src/renderer/src/state/previews';
import type { ComputerWindow } from '../../../src/shared/computer';
import type { Block } from '../../../src/shared/transcript';
import { copy } from '../../../src/themes/active';
import { PreviewCard } from '../../../src/renderer/src/components/chat/PreviewCard';
import { useLiveStream } from '../../../src/renderer/src/components/chat/use-live-stream';

/** The window the agent works in: live while it holds the computer, and its last view afterwards. */

/** The newest screenshot the agent took of the window. */
function findScreenshot(blocks: Block[], windowId: number): string | undefined {
  for (let i = blocks.length - 1; i >= 0; i--) {
    const block = blocks[i];
    if (block.kind === 'tool' && block.image && block.args.window === windowId) {
      return block.image;
    }
  }

  return undefined;
}

/**
 * The picture to draw over the video, if any. A window off screen leaves its stream standing still, so a screenshot taken since
 * then is newer than what the video shows.
 */
function useStill(target: ComputerWindow, screenshot: string | undefined, hasFrame: boolean, saved: string | undefined) {
  const whenHidden = useRef(screenshot);
  if (target.isOnScreen) {
    whenHidden.current = screenshot;
  }

  if (!hasFrame) {
    return saved ?? screenshot;
  }

  return !target.isOnScreen && screenshot !== whenHidden.current ? screenshot : undefined;
}

function LiveCard({ threadId, target, doing, blocks }: { threadId: string; target: ComputerWindow; doing: string; blocks: Block[] }) {
  const card = useRef<HTMLDivElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const hasFrame = useLiveStream(card, video, threadId, { kind: 'window', windowId: target.windowId });
  const still = useStill(target, findScreenshot(blocks, target.windowId), hasFrame, lastFrames.value[frameKey(threadId, target.windowId)]);

  return (
    <PreviewCard
      cardRef={card}
      picture={
        <>
          <video ref={video} muted playsInline aria-label={copy.chat.computer.preview(target.appName)} class="h-full w-full object-contain" />
          {still && <img src={still} alt="" class="absolute inset-0 h-full w-full bg-muted object-contain" />}
          {!still && !hasFrame && <Monitor size={24} class="absolute text-muted-foreground" />}
        </>
      }
      icon={<Monitor size={16} class="shrink-0" />}
      title={target.appName}
      detail={target.isOnScreen ? doing : copy.chat.computer.notOnScreen}
      open={{ label: copy.chat.computer.showApp, onClick: () => void computerClient.showApp() }}
    />
  );
}

/** The last thing in the conversation while this chat works in a window. */
export function ComputerCard({ threadId, blocks }: { threadId: string | null; blocks: Block[] }) {
  const session = computerSession.value;
  if (!threadId || session?.threadId !== threadId || !session.window) {
    return null;
  }

  return <LiveCard key={session.window.windowId} threadId={threadId} target={session.window} doing={session.doing} blocks={blocks} />;
}
