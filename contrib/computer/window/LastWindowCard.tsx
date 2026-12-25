import { Monitor } from 'lucide-preact';
import { frameKey, lastFrames } from '../../../src/renderer/src/state/previews';
import { copy } from '../../../src/themes/active';
import { copy as computerCopy } from '../copy';
import { PreviewCard } from '../../../src/renderer/src/components/chat/PreviewCard';

/** What stays in the conversation where the agent worked in a window. */
export function LastWindowCard({ threadId, appName, windowId, image }: { threadId: string; appName: string; windowId: number; image?: string }) {
  const still = lastFrames.value[frameKey(threadId, windowId)] ?? image;

  return (
    <PreviewCard
      picture={still && <img src={still} alt={computerCopy.banner.preview(appName)} class="h-full w-full object-contain" />}
      icon={<Monitor size={16} class="shrink-0" />}
      title={appName}
      detail={copy.chat.preview.lastView}
    />
  );
}
