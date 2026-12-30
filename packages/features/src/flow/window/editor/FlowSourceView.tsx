import { copy } from '@mempengy/shared/feature-api/shared';
import { copy as flowCopy } from '@mempengy/shared/features/flow/copy';
import { Button } from '@mempengy/ui/components/ui/button';
import type { FlowSource } from './use-flow-source';

/** The diagram as JSON: editable, or read only when it cannot be drawn. */
export function FlowSourceView({ raw, error, source }: { raw: string; error: string | null; source: FlowSource }) {
  const { sourceDraft, sourceError, setShowSource, applySource, editSource } = source;

  return (
    <div className="flex h-full flex-col gap-2 p-4">
      {error && <div className="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">{error}</div>}
      {error ? (
        <pre className="scroll-y min-h-0 flex-1 overflow-auto rounded-lg border bg-muted/40 p-3 font-mono text-[11px] leading-5 select-text">
          <code>{raw}</code>
        </pre>
      ) : (
        <>
          <textarea
            className="min-h-0 flex-1 resize-none rounded-lg border bg-muted/40 p-3 font-mono text-[11px] leading-5 caret-primary outline-none transition-colors focus:border-foreground/30 dark:focus:border-highlight/25 select-text"
            spellCheck={false}
            aria-label={flowCopy.editor.json}
            value={sourceDraft}
            onChange={(e) => editSource(e.currentTarget.value)}
          />
          {sourceError && <div className="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">{sourceError}</div>}
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setShowSource(false)}>
              {copy.common.discard}
            </Button>
            <Button onClick={applySource} disabled={sourceDraft === raw}>
              {flowCopy.editor.applyChanges}
            </Button>
          </div>
        </>
      )}
    </div>
  );
}
