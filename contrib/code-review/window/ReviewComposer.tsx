import { ArrowLeft, Lock, Sparkles, TriangleAlert } from 'lucide-preact';
import { cn } from '../../../src/feature-api/renderer';
import { Button } from '@/components/ui/button';
import { Kbd } from '@/components/ui/kbd';
import { Textarea } from '@/components/ui/textarea';
import { hasPersonaMention } from '../common/mention-guard';
import { copy } from '../copy';

export type ComposerMode = 'public' | 'private';

function placeholderFor(options: { isPrivate: boolean; isRemote: boolean; remoteName: string; persona: string }): string {
  if (options.isPrivate) {
    return copy.thread.askAiPlaceholder;
  }

  return options.isRemote ? copy.thread.replyPlaceholder(options.remoteName) : copy.thread.localPlaceholder(options.persona);
}

function MentionWarning({ persona, remoteName, onMoveToPrivate }: { persona: string; remoteName: string; onMoveToPrivate: () => void }) {
  return (
    <div class="mx-2 mb-2 flex items-center gap-2 rounded-md bg-warning/15 px-2.5 py-1.5 text-xs text-warning">
      <TriangleAlert size={13} class="shrink-0" />
      <span class="min-w-0 flex-1">{copy.thread.mentionHere(persona, remoteName)}</span>
      <Button variant="outline" size="xs" onClick={onMoveToPrivate}>
        {copy.thread.askPrivately}
      </Button>
    </div>
  );
}

function ComposerFooter({
  isRemote,
  isPrivate,
  submitLabel,
  canSubmit,
  onModeChange,
  onSubmit,
  onCancel
}: {
  isRemote: boolean;
  isPrivate: boolean;
  submitLabel: string;
  canSubmit: boolean;
  onModeChange: (mode: ComposerMode) => void;
  onSubmit: () => void;
  onCancel?: () => void;
}) {
  return (
    <div class="flex items-center gap-1.5 border-t px-2 py-1.5">
      {isRemote && !isPrivate && (
        <Button variant="ghost" size="sm" onClick={() => onModeChange('private')}>
          <Sparkles size={12} />
          {copy.thread.askClaude}
        </Button>
      )}
      {isPrivate && (
        <Button variant="ghost" size="sm" onClick={() => onModeChange('public')}>
          <ArrowLeft size={12} />
          {copy.thread.backToReply}
        </Button>
      )}
      <span class="flex-1" />
      {onCancel && (
        <Button variant="ghost" size="sm" onClick={onCancel}>
          {copy.thread.cancel}
        </Button>
      )}
      <Button size="sm" disabled={!canSubmit} onClick={onSubmit}>
        {submitLabel}
        {canSubmit && <Kbd class="border-primary-foreground/30 bg-primary-foreground/15 text-primary-foreground">⌘↵</Kbd>}
      </Button>
    </div>
  );
}

/**
 * One bordered field with a footer toolbar, used for a reply and for a new comment. Where the text goes is part of the field:
 * the send button names it, and private mode tints the whole field and says it is never posted.
 */
export function ReviewComposer({
  isRemote,
  remoteName,
  persona,
  mode,
  onModeChange,
  value,
  onValueChange,
  onSubmit,
  submitLabel,
  onCancel,
  onMoveToPrivate,
  isBusy,
  rows = 3
}: {
  isRemote: boolean;
  remoteName: string;
  persona: string;
  mode: ComposerMode;
  onModeChange: (mode: ComposerMode) => void;
  value: string;
  onValueChange: (value: string) => void;
  onSubmit: () => void;
  submitLabel: string;
  onCancel?: () => void;
  onMoveToPrivate: () => void;
  isBusy: boolean;
  rows?: number;
}) {
  const isPrivate = isRemote && mode === 'private';
  const hasLeak = !isPrivate && isRemote && hasPersonaMention(value, persona);
  const canSubmit = value.trim().length > 0 && !hasLeak && !isBusy;

  return (
    <div
      class={cn(
        'overflow-hidden rounded-lg border bg-card transition-colors focus-within:border-foreground/30',
        isPrivate && 'border-primary/30 bg-primary/5 focus-within:border-primary/50'
      )}
    >
      {isPrivate && (
        <div class="flex items-center gap-1.5 px-3 pt-2 text-[11px] font-medium text-primary">
          <Lock size={11} />
          {copy.thread.privateQuestion}
        </div>
      )}

      <Textarea
        rows={rows}
        value={value}
        onInput={(e) => onValueChange((e.target as HTMLTextAreaElement).value)}
        onKeyDown={(e) => {
          if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
            e.preventDefault();
            if (canSubmit) {
              onSubmit();
            }
          } else if (e.key === 'Escape' && onCancel) {
            onCancel();
          }
        }}
        placeholder={placeholderFor({ isPrivate, isRemote, remoteName, persona })}
        class="min-h-14 resize-none rounded-none border-0 bg-transparent text-xs shadow-none focus:border-transparent"
      />

      {hasLeak && <MentionWarning persona={persona} remoteName={remoteName} onMoveToPrivate={onMoveToPrivate} />}

      <ComposerFooter
        isRemote={isRemote}
        isPrivate={isPrivate}
        submitLabel={isPrivate ? copy.thread.ask : submitLabel}
        canSubmit={canSubmit}
        onModeChange={onModeChange}
        onSubmit={onSubmit}
        onCancel={onCancel}
      />
    </div>
  );
}
