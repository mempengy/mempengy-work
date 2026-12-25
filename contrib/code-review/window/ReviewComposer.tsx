import { ArrowLeft, Lock, Sparkles, TriangleAlert } from 'lucide-preact';
import { cn, MentionField } from '../../../src/feature-api/renderer';
import { Button } from '@/components/ui/button';
import { Kbd } from '@/components/ui/kbd';
import { hasPersonaMention } from '../common/mention-guard';
import { copy } from '../copy';

export type ComposerMode = 'public' | 'private';

function placeholderFor(options: { isPrivate: boolean; isPrivateOnly: boolean; isRemote: boolean; remoteName: string; persona: string }): string {
  if (options.isPrivateOnly) {
    return copy.thread.replyToPersona(options.persona);
  }

  if (options.isPrivate) {
    return copy.thread.askPlaceholder(options.persona);
  }

  return options.isRemote ? copy.thread.replyPlaceholder(options.remoteName) : copy.thread.localPlaceholder(options.persona);
}

/** What the text and the mode say about where it goes: private, a mention the agent will answer, or one that would leak onto the remote. */
function composerFlags(input: { isRemote: boolean; isPrivateOnly: boolean; mode: ComposerMode; value: string; persona: string; isBusy: boolean }) {
  const isPrivate = input.isPrivateOnly || (input.isRemote && input.mode === 'private');
  const mentionsPersona = !isPrivate && hasPersonaMention(input.value, input.persona);

  const hasLeak = mentionsPersona && input.isRemote;

  return { isPrivate, willReply: mentionsPersona && !input.isRemote, hasLeak, canSubmit: input.value.trim().length > 0 && !hasLeak && !input.isBusy };
}

function WillReplyHint({ persona }: { persona: string }) {
  return (
    <div class="enter flex items-center gap-1.5 px-3 pb-2 text-[11px] font-medium text-primary">
      <Sparkles size={11} />
      {copy.thread.willReply(persona)}
    </div>
  );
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
  isFlat,
  persona,
  isRemote,
  isPrivate,
  submitLabel,
  canSubmit,
  onModeChange,
  onSubmit,
  onCancel
}: {
  isFlat: boolean;
  persona: string;
  isRemote: boolean;
  isPrivate: boolean;
  submitLabel: string;
  canSubmit: boolean;
  onModeChange: (mode: ComposerMode) => void;
  onSubmit: () => void;
  onCancel?: () => void;
}) {
  return (
    <div class={cn('flex items-center gap-1.5 px-2 py-1.5', !isFlat && 'border-t')}>
      {isRemote && !isPrivate && (
        <Button variant="ghost" size="sm" onClick={() => onModeChange('private')}>
          <Sparkles size={12} />
          {copy.thread.askPersona(persona)}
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
  rows = 3,
  isPrivateOnly = false,
  isFlat = false,
  autoFocus = false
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
  /** Always private, with no way to post: a reply to a finding. */
  isPrivateOnly?: boolean;
  /** A band across the card it sits in, with no border or corners of its own, so it is not a box inside a box. */
  isFlat?: boolean;
  autoFocus?: boolean;
}) {
  const { isPrivate, willReply, hasLeak, canSubmit } = composerFlags({ isRemote, isPrivateOnly, mode, value, persona, isBusy });

  return (
    <div
      class={cn(
        'transition-colors',
        isFlat ? 'bg-muted/40 focus-within:bg-muted/70' : 'overflow-hidden rounded-lg border bg-card focus-within:border-foreground/30',
        isPrivate && !isFlat && 'border-primary/30 bg-primary/5 focus-within:border-primary/50'
      )}
    >
      {isPrivate && !isPrivateOnly && (
        <div class="flex items-center gap-1.5 px-3 pt-2 text-[11px] font-medium text-primary">
          <Lock size={11} />
          {copy.thread.privateQuestion(persona)}
        </div>
      )}

      <MentionField
        text={value}
        onText={onValueChange}
        onSend={() => canSubmit && onSubmit()}
        onCancel={() => onCancel?.()}
        rows={rows}
        placeholder={placeholderFor({ isPrivate, isPrivateOnly, isRemote, remoteName, persona })}
        isBare
        showAsked={false}
        isPersonaOnly
        autoFocus={autoFocus}
      />

      {willReply && <WillReplyHint persona={persona} />}

      {hasLeak && <MentionWarning persona={persona} remoteName={remoteName} onMoveToPrivate={onMoveToPrivate} />}

      <ComposerFooter
        isFlat={isFlat}
        persona={persona}
        isRemote={isRemote && !isPrivateOnly}
        isPrivate={isPrivate && !isPrivateOnly}
        submitLabel={isPrivate && !isPrivateOnly ? copy.thread.ask : submitLabel}
        canSubmit={canSubmit}
        onModeChange={onModeChange}
        onSubmit={onSubmit}
        onCancel={onCancel}
      />
    </div>
  );
}
