import { copy } from '@mempengy/themes/active';
import { ActorMark } from '../../actors/ActorMark';
import { agentLook, releaseClaim } from '../../actors/looks';
import type { Claim } from '../../chat-slots';

/** What lies over the document: that it was deleted, that a save failed, a blocked edit notice, or how much is still to be written. */
export function DocBanners({
  has,
  saveError,
  pending,
  isWriting,
  blockedClaim
}: {
  has: boolean;
  saveError: string;
  pending: number;
  isWriting: boolean;
  blockedClaim?: Claim | null;
}) {
  const blockedLook = blockedClaim ? agentLook(blockedClaim.actor) : undefined;

  return (
    <>
      {!has && (
        <div className="enter-soft absolute inset-0 z-10 flex flex-col items-center justify-center gap-1 px-8 text-center">
          <div className="text-sm font-medium">{copy.editor.doc.deleted}</div>
          <div className="text-xs text-muted-foreground">{copy.common.closeTab}</div>
        </div>
      )}
      {saveError && (
        <div className="absolute inset-x-0 top-0 z-10 border-b bg-destructive/10 px-3 py-1.5 text-xs text-destructive backdrop-blur">
          {copy.editor.save.failed(saveError)}
        </div>
      )}
      {has && blockedClaim && blockedLook && (
        <div
          role="status"
          aria-live="polite"
          className="enter-soft absolute left-1/2 top-2 z-20 flex -translate-x-1/2 items-center gap-2 rounded-full border bg-popover/95 py-1 pl-2.5 pr-1.5 text-xs font-medium text-foreground shadow-popover backdrop-blur"
        >
          <ActorMark actor={blockedClaim.actor} size={15} />
          <span>{copy.claims.lockedNotice(blockedLook.name)}</span>
          <button
            type="button"
            className="cursor-pointer rounded-full border bg-muted/60 px-2 py-0.5 text-[11px] font-medium text-foreground transition-colors hover:bg-accent hover:text-destructive"
            onClick={() => releaseClaim({ ...blockedClaim, blockId: undefined })}
          >
            {copy.claims.release}
          </button>
        </div>
      )}
      {has && !blockedClaim && pending > 0 && (
        <div className="enter-soft absolute left-1/2 top-2 z-10 flex -translate-x-1/2 items-center gap-1.5 rounded-full border bg-popover/95 px-3 py-1 text-[11px] font-medium text-muted-foreground shadow-popover backdrop-blur">
          {isWriting && <span className="size-1.5 animate-pulse rounded-full bg-primary" />}
          {isWriting ? copy.editor.doc.writingLeft(pending) : copy.editor.doc.notWritten(pending)}
        </div>
      )}
    </>
  );
}
