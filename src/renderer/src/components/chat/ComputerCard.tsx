import { ArrowUpRight, Maximize2, Minimize2, Monitor } from 'lucide-preact';
import type { ComponentChildren } from 'preact';
import { useRef, useState } from 'preact/hooks';
import { api } from '@/api';
import { computerSession, frameKey, lastFrames } from '@/state/computer';
import { cn } from '@/lib/utils';
import type { ComputerWindow } from '../../../../shared/computer';
import type { Block } from '../../../../shared/transcript';
import { copy } from '../../../../themes/active';
import { Button } from '../ui/button';
import { useWindowStream } from './use-window-stream';

/** The window the agent works in: live while it holds the computer, and its last view afterwards. */

interface FrameProps {
  isLarge: boolean;
  children: ComponentChildren;
}

function Frame({ isLarge, children }: FrameProps) {
  return (
    <div class={cn('relative flex shrink-0 items-center justify-center overflow-hidden rounded-lg border bg-muted', isLarge ? 'h-96 w-full' : 'h-28 w-44')}>
      {children}
    </div>
  );
}

function EnlargeButton({ isLarge, onToggle }: { isLarge: boolean; onToggle: () => void }) {
  const label = isLarge ? copy.chat.computer.shrink : copy.chat.computer.enlarge;

  return (
    <Button variant="ghost" size="icon" aria-label={label} title={label} aria-pressed={isLarge} onClick={onToggle}>
      {isLarge ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
    </Button>
  );
}

function Title({ appName, detail }: { appName: string; detail: string }) {
  return (
    <div class="min-w-0 flex-1">
      <div class="flex items-center gap-2 text-[15px]">
        <Monitor size={16} class="shrink-0" />
        <span class="truncate">{appName}</span>
      </div>
      <div class="truncate text-[13px] text-muted-foreground">{detail}</div>
    </div>
  );
}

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
  const [isLarge, setLarge] = useState(false);
  const key = frameKey(threadId, target.windowId);
  const hasFrame = useWindowStream(card, video, key);
  const still = useStill(target, findScreenshot(blocks, target.windowId), hasFrame, lastFrames.value[key]);

  return (
    <div ref={card} class={cn('flex gap-3 rounded-xl border bg-card p-2.5', isLarge ? 'flex-col-reverse' : 'items-center')}>
      <Frame isLarge={isLarge}>
        <video ref={video} muted playsInline aria-label={copy.chat.computer.preview(target.appName)} class="h-full w-full object-contain" />
        {still && <img src={still} alt="" class="absolute inset-0 h-full w-full bg-muted object-contain" />}
        {!still && !hasFrame && <Monitor size={24} class="absolute text-muted-foreground" />}
      </Frame>
      <div class="flex min-w-0 flex-1 items-center gap-2 self-stretch">
        <Title appName={target.appName} detail={target.isOnScreen ? doing : copy.chat.computer.notOnScreen} />
        <Button
          variant="ghost"
          size="icon"
          aria-label={copy.chat.computer.showApp}
          title={copy.chat.computer.showApp}
          onClick={() => void api.computer.showApp()}
        >
          <ArrowUpRight size={16} />
        </Button>
        <EnlargeButton isLarge={isLarge} onToggle={() => setLarge((wasLarge) => !wasLarge)} />
      </div>
    </div>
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

/** What stays in the conversation where the agent worked in a window. */
export function LastViewCard({ threadId, appName, windowId, image }: { threadId: string; appName: string; windowId: number; image?: string }) {
  const [isLarge, setLarge] = useState(false);
  const still = lastFrames.value[frameKey(threadId, windowId)] ?? image;

  return (
    <div class={cn('flex gap-3 rounded-xl border bg-card p-2.5', isLarge ? 'flex-col-reverse' : 'items-center')}>
      {still && (
        <Frame isLarge={isLarge}>
          <img src={still} alt={copy.chat.computer.preview(appName)} class="h-full w-full object-contain" />
        </Frame>
      )}
      <div class="flex min-w-0 flex-1 items-center gap-2">
        <Title appName={appName} detail={copy.chat.computer.lastView} />
        {still && <EnlargeButton isLarge={isLarge} onToggle={() => setLarge((wasLarge) => !wasLarge)} />}
      </div>
    </div>
  );
}
