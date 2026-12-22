import { copy } from '../../../../themes/active';

/** What lies over the document: that it was deleted, that a save failed, or how much is still to be written. */
export function DocBanners({ has, saveError, pending, isWriting }: { has: boolean; saveError: string; pending: number; isWriting: boolean }) {
  return (
    <>
      {!has && (
        <div class="enter-soft absolute inset-0 z-10 flex flex-col items-center justify-center gap-1 px-8 text-center">
          <div class="text-sm font-medium">{copy.editor.doc.deleted}</div>
          <div class="text-xs text-muted-foreground">{copy.common.closeTab}</div>
        </div>
      )}
      {saveError && (
        <div class="absolute inset-x-0 top-0 z-10 border-b bg-destructive/10 px-3 py-1.5 text-xs text-destructive backdrop-blur">
          {copy.editor.save.failed(saveError)}
        </div>
      )}
      {has && pending > 0 && (
        <div class="enter-soft absolute left-1/2 top-2 z-10 flex -translate-x-1/2 items-center gap-1.5 rounded-full border bg-popover/95 px-3 py-1 text-[11px] font-medium text-muted-foreground shadow-popover backdrop-blur">
          {isWriting && <span class="size-1.5 animate-pulse rounded-full bg-primary" />}
          {isWriting ? copy.editor.doc.writingLeft(pending) : copy.editor.doc.notWritten(pending)}
        </div>
      )}
    </>
  );
}
