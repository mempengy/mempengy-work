import { ArrowUp, Lock, MessageSquare, Sparkles, TriangleAlert } from 'lucide-react';
import { cn, MentionField } from '@mempengy/feature-api/renderer';
import { Button } from '@mempengy/ui/components/ui/button';
import { Kbd } from '@mempengy/ui/components/ui/kbd';
import { hasPersonaMention } from '@mempengy/shared/features/code-review/common/mention-guard';
import { copy } from '@mempengy/shared/features/code-review/copy';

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

function DestinationSwitcher({
  mode,
  remoteName,
  persona,
  onChange
}: {
  mode: ComposerMode;
  remoteName: string;
  persona: string;
  onChange: (mode: ComposerMode) => void;
}) {
  return (
    <div className="inline-flex rounded-md bg-secondary/80 p-0.5 text-[11.5px]" role="group" aria-label={copy.thread.destinationLabel}>
      <button
        type="button"
        aria-pressed={mode === 'public'}
        onClick={() => onChange('public')}
        className={cn(
          'inline-flex h-6 items-center gap-1 rounded px-2 font-medium transition-[background-color,color,box-shadow] duration-150',
          mode === 'public' ? 'bg-background text-foreground shadow-card' : 'text-muted-foreground hover:text-foreground'
        )}
      >
        <MessageSquare size={11} />
        {copy.thread.commentPublic(remoteName)}
      </button>
      <button
        type="button"
        aria-pressed={mode === 'private'}
        onClick={() => onChange('private')}
        className={cn(
          'inline-flex h-6 items-center gap-1 rounded px-2 font-medium transition-[background-color,color,box-shadow] duration-150',
          mode === 'private' ? 'bg-background text-primary shadow-card' : 'text-muted-foreground hover:text-foreground'
        )}
      >
        <Lock size={11} />
        {copy.thread.askPrivate(persona)}
      </button>
    </div>
  );
}

function WillReplyHint({ isVisible, persona }: { isVisible: boolean; persona: string }) {
  return (
    <div
      className={cn('grid transition-[grid-template-rows,opacity] duration-150 ease-[var(--ease)]', isVisible ? 'pb-1.5' : 'pointer-events-none')}
      style={{ gridTemplateRows: isVisible ? '1fr' : '0fr', opacity: isVisible ? 1 : 0 }}
      aria-hidden={!isVisible}
    >
      <div className="min-h-0 overflow-hidden">
        <div className="flex items-center gap-1.5 px-2.5 pt-0.5 text-[11px] font-medium text-primary">
          <Sparkles size={11} />
          {copy.thread.willReply(persona)}
        </div>
      </div>
    </div>
  );
}

function MentionWarning({ persona, remoteName, onMoveToPrivate }: { persona: string; remoteName: string; onMoveToPrivate: () => void }) {
  return (
    <div className="mx-2.5 mb-2 flex items-center gap-2 rounded-md bg-warning/15 px-2.5 py-1.5 text-xs text-warning">
      <TriangleAlert size={13} className="shrink-0" />
      <span className="min-w-0 flex-1">{copy.thread.mentionHere(persona, remoteName)}</span>
      <Button variant="outline" size="xs" onClick={onMoveToPrivate}>
        {copy.thread.askPrivately}
      </Button>
    </div>
  );
}

function ComposerFooter({
  isFlat,
  isPrivate,
  submitLabel,
  canSubmit,
  onSubmit,
  onCancel
}: {
  isFlat: boolean;
  isPrivate: boolean;
  submitLabel: string;
  canSubmit: boolean;
  onSubmit: () => void;
  onCancel?: () => void;
}) {
  return (
    <div className={cn('flex items-center gap-1.5 px-2.5 py-2', !isFlat && 'border-t', isPrivate && 'border-primary/15')}>
      <span className="flex-1" />
      {onCancel && (
        <Button variant="ghost" size="sm" onClick={onCancel}>
          {copy.thread.cancel}
        </Button>
      )}
      <Button size="sm" disabled={!canSubmit} onClick={onSubmit}>
        {submitLabel}
        {canSubmit && <Kbd className="border-primary-foreground/30 bg-primary-foreground/15 text-primary-foreground">⌘↵</Kbd>}
      </Button>
    </div>
  );
}

/**
 * One bordered field with a footer toolbar, used for a reply and for a new comment. On remote reviews, a clear segmented
 * toggle lets the engineer pick Public vs. Private with zero ambiguity.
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
  /** A band across the card it sits in, with a recessed input well so it feels grounded without double borders. */
  isFlat?: boolean;
  autoFocus?: boolean;
}) {
  const { isPrivate, willReply, hasLeak, canSubmit } = composerFlags({ isRemote, isPrivateOnly, mode, value, persona, isBusy });
  const actionLabel = isPrivate && !isPrivateOnly ? copy.thread.ask : submitLabel;

  return (
    <div
      className={cn(
        'transition-[background-color,border-color,box-shadow] duration-150',
        isFlat
          ? 'bg-muted/35 p-2.5'
          : 'overflow-hidden rounded-lg border bg-card shadow-card focus-within:border-foreground/25 focus-within:shadow-composer-focus'
      )}
    >
      <div
        className={cn(
          isFlat &&
            'overflow-hidden rounded-lg border bg-card transition-[border-color,box-shadow] duration-150 focus-within:border-foreground/25 focus-within:shadow-composer'
        )}
      >
        {isRemote && !isPrivateOnly && (
          <div className="flex flex-wrap items-center justify-between gap-2 px-2.5 pt-2">
            <DestinationSwitcher mode={mode} remoteName={remoteName} persona={persona} onChange={onModeChange} />
            {isPrivate && <span className="text-[11px] font-medium text-primary">{copy.thread.onlyYouSee}</span>}
          </div>
        )}

        {isFlat ? (
          <div className={cn('flex min-h-9', value.includes('\n') ? 'items-end' : 'items-center')}>
            <div className="min-w-0 flex-1 [&_textarea]:m-0 [&_textarea]:py-[6px] [&_textarea]:leading-5">
              <MentionField
                text={value}
                onText={onValueChange}
                onSend={() => canSubmit && onSubmit()}
                onCancel={() => onCancel?.()}
                rows={1}
                placeholder={placeholderFor({ isPrivate, isPrivateOnly, isRemote, remoteName, persona })}
                isBare
                showAsked={false}
                isPersonaOnly
                autoFocus={autoFocus}
              />
            </div>
            <div className="flex shrink-0 items-center gap-1 px-1.5 py-1">
              {onCancel && (
                <Button variant="ghost" size="xs" className="h-6 px-2" onClick={onCancel}>
                  {copy.thread.cancel}
                </Button>
              )}
              <button
                type="button"
                aria-label={actionLabel}
                title={actionLabel}
                disabled={!canSubmit}
                onClick={onSubmit}
                className={cn(
                  'grid size-6 shrink-0 place-items-center rounded-md transition-colors',
                  canSubmit ? 'bg-primary text-primary-foreground' : 'text-muted-foreground/50'
                )}
              >
                <ArrowUp size={14} aria-hidden />
              </button>
            </div>
          </div>
        ) : (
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
        )}

        <WillReplyHint isVisible={willReply} persona={persona} />

        {hasLeak && <MentionWarning persona={persona} remoteName={remoteName} onMoveToPrivate={onMoveToPrivate} />}

        {!isFlat && (
          <ComposerFooter
            isFlat={false}
            isPrivate={isPrivate && !isPrivateOnly}
            submitLabel={actionLabel}
            canSubmit={canSubmit}
            onSubmit={onSubmit}
            onCancel={onCancel}
          />
        )}
      </div>
    </div>
  );
}
