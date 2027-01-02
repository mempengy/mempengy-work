import { ArrowUp, ListPlus, Paperclip, Square } from 'lucide-react';
import { useRef } from 'react';
import { settings } from '@/state';
import { currentPlace } from '@/api';
import { cloudCondition } from '../../state/library';
import { addFiles, pendingOf } from '@/attachments';
import { retryPendingSubmission, stopRun } from '@/agent';
import { hasPendingBubbles } from '@/session-progress';
import { workspaceStarting } from '@/tool-drafts';
import { chatSlots } from '@/chat-slots';
import { cn } from '@/lib/utils';
import { Button } from '../ui/button';
import { Tip } from '../ui/tooltip';
import { ModelPicker, PermissionPicker, PlanToggle, ProviderUsageMeter } from './composer-parts';
import { copy } from '@mempengy/themes/active';
import { useComposerKey, usePaneThreadId } from '@/pane-context';

function sendTitle(needsFolder: boolean, needsModel: boolean, hasContent: boolean): string | undefined {
  if (needsFolder) {
    return copy.chat.composer.needFolderTitle;
  }

  if (needsModel) {
    return copy.chat.composer.needModelTitle;
  }

  return hasContent ? undefined : copy.chat.composer.emptyTitle;
}

/** What the send button stops instead of sending: the run, or else the agents the user waits for while there is nothing to send. */
function stopButtonOf(threadId: string | null, isBusy: boolean, hasContent: boolean) {
  if (isBusy) {
    return { label: copy.chat.composer.stop, title: copy.chat.composer.stopTitle, run: () => void stopRun(threadId) };
  }

  const awaited = hasContent ? null : (chatSlots.awaited?.(threadId) ?? null);

  return awaited && { label: awaited.stopLabel, title: awaited.stopLabel, run: awaited.stop };
}

interface ComposerToolbarProps {
  draft: string;
  /** The agent is working, or waits on the user. */
  isBusy: boolean;
  needsFolder: boolean;
  needsModel: boolean;
  modelPicker: { open: boolean; onOpenChange: (open: boolean) => void };
  onSubmit: () => void;
}

function isPreparing(phase: string | undefined) {
  return !!phase && phase !== 'failed';
}

function RetrySession({ isVisible, onSubmit }: { isVisible: boolean; onSubmit: () => void }) {
  return isVisible ? (
    <div role="status" className="enter flex items-center gap-2 text-xs text-muted-foreground">
      {copy.chat.status.sessionFailed}
      <Button variant="outline" size="xs" onClick={onSubmit}>
        {copy.chat.status.retrySession}
      </Button>
    </div>
  ) : null;
}

function ActionButtons({
  isBusy,
  hasContent,
  needsFolder,
  needsModel,
  stop,
  onSubmit
}: {
  isBusy: boolean;
  hasContent: boolean;
  needsFolder: boolean;
  needsModel: boolean;
  stop: ReturnType<typeof stopButtonOf>;
  onSubmit: () => void;
}) {
  return (
    <div className="ml-auto flex shrink-0 items-center gap-1.5">
      <ProviderUsageMeter />
      {isBusy && hasContent && (
        <Button
          size="icon"
          className="size-8 rounded-full"
          disabled={needsModel}
          onClick={onSubmit}
          aria-label={copy.chat.composer.queue}
          title={copy.chat.composer.queueTitle}
        >
          <ListPlus size={15} />
        </Button>
      )}
      {stop ? (
        <Button size="icon" variant="outline" className="pop size-8 rounded-full" onClick={stop.run} aria-label={stop.label} title={stop.title}>
          <Square size={11} fill="currentColor" />
        </Button>
      ) : (
        <Button
          size="icon"
          className={cn(
            'size-8 rounded-full transition-[background-color,color,transform] duration-200 ease-[var(--ease)]',
            hasContent && !needsFolder && !needsModel ? 'scale-100' : 'scale-95'
          )}
          disabled={!hasContent || needsFolder || needsModel}
          onClick={onSubmit}
          aria-label={copy.chat.composer.send}
          title={sendTitle(needsFolder, needsModel, hasContent)}
        >
          <ArrowUp size={15} />
        </Button>
      )}
    </div>
  );
}

function composerStatusLabel(): string {
  const placeId = currentPlace.value;
  if (placeId) {
    const condition = cloudCondition(placeId);
    if (condition === 'offline') {
      return copy.sidebar.footer.offline;
    }

    if (condition === 'sign-in-required') {
      return copy.sidebar.footer.signInRequired;
    }
  }

  return copy.common.starting;
}

/** The row under the message box: attach, the choices for the run, and send or stop. */
export function ComposerToolbar({ draft, isBusy, needsFolder, needsModel, modelPicker, onSubmit }: ComposerToolbarProps) {
  const picker = useRef<HTMLInputElement>(null);
  const composerKey = useComposerKey();
  const threadId = usePaneThreadId();
  const FeatureToggle = chatSlots.mode?.Toggle;
  const hasContent = !!(draft.trim() || pendingOf(composerKey).length);
  // With nothing to send, the button stops whoever the user waits for.
  const phase = threadId ? workspaceStarting.value[threadId]?.phase : undefined;
  const isRetryable = phase === 'failed' && (hasPendingBubbles(threadId) || hasContent);
  const handleRetry = () => {
    if (hasPendingBubbles(threadId)) {
      void retryPendingSubmission(threadId);
    } else {
      onSubmit();
    }
  };

  const stop = stopButtonOf(threadId, isBusy || isPreparing(phase), hasContent);

  return (
    <div className="mt-3 flex min-w-0 items-center gap-1.5 px-2.5 pb-2.5">
      <input
        ref={picker}
        type="file"
        multiple
        hidden
        onChange={(e) => {
          const el = e.target as HTMLInputElement;
          void addFiles(composerKey, [...(el.files ?? [])]);
          el.value = '';
        }}
      />
      <Tip label={copy.chat.composer.attachTitle}>
        <Button variant="ghost" size="icon" className="shrink-0" aria-label={copy.chat.composer.attach} onClick={() => picker.current?.click()}>
          <Paperclip size={14} />
        </Button>
      </Tip>
      {!settings.value && (
        <span role="status" className="text-xs text-muted-foreground">
          {composerStatusLabel()}
        </span>
      )}
      <ModelPicker {...modelPicker} />
      <PermissionPicker />
      {FeatureToggle && <FeatureToggle />}
      <PlanToggle />
      <RetrySession isVisible={isRetryable} onSubmit={handleRetry} />
      <ActionButtons
        isBusy={isBusy || isPreparing(phase)}
        hasContent={hasContent}
        needsFolder={needsFolder}
        needsModel={needsModel}
        stop={stop}
        onSubmit={onSubmit}
      />
    </div>
  );
}
