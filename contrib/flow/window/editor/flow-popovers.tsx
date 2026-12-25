import { useRef } from 'preact/hooks';
import { Trash2 } from 'lucide-preact';
import type { FlowNodeKind } from '../../common/flow';
import { copy } from '../../../../src/feature-api/shared';
import { copy as flowCopy } from '../../copy';
import { Button } from '../../../../src/renderer/src/components/ui/button';
import { Input } from '../../../../src/renderer/src/components/ui/input';
import { Popover, PopoverContent, PopoverTrigger } from '../../../../src/renderer/src/components/ui/popover';
import { Textarea } from '../../../../src/renderer/src/components/ui/textarea';
import type { EdgeDraft, FlowPanels } from './use-flow-panels';

const submitOnEnter = (action: () => void) => (e: KeyboardEvent) => {
  if (e.key === 'Enter' && !e.shiftKey && !(e.target as HTMLElement).matches('textarea')) {
    e.preventDefault();
    action();
  } else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
    e.preventDefault();
    action();
  }
};

/** An invisible point on the canvas for a popover to open at. */
function AnchorTrigger({ anchor }: { anchor: { x: number; y: number } }) {
  return (
    <PopoverTrigger asChild>
      <button
        type="button"
        aria-hidden="true"
        tabIndex={-1}
        class="pointer-events-none absolute z-0 size-px opacity-0"
        style={{ left: anchor.x, top: anchor.y }}
      />
    </PopoverTrigger>
  );
}

/** The delete, cancel and save buttons at the foot of a popover. */
function PopoverActions({ onDelete, onCancel, onSave }: { onDelete: () => void; onCancel: () => void; onSave: () => void }) {
  return (
    <div class="flex justify-between gap-2 pt-2">
      <Button variant="danger" onClick={onDelete}>
        <Trash2 size={13} />
        {copy.common.delete}
      </Button>
      <div class="flex gap-2">
        <Button variant="ghost" onClick={onCancel}>
          {copy.common.cancel}
        </Button>
        <Button onClick={onSave}>{copy.common.save}</Button>
      </div>
    </div>
  );
}

function NodeFields({ panels }: { panels: FlowPanels }) {
  const { nodeDraft, setNodeDraft } = panels;

  return (
    <>
      <label class="block space-y-1 text-xs font-medium">
        {flowCopy.editor.label}
        <Input autoFocus value={nodeDraft.label} onInput={(e) => setNodeDraft((draft) => ({ ...draft, label: e.currentTarget.value }))} />
      </label>
      <label class="block space-y-1 text-xs font-medium">
        {flowCopy.editor.description}
        <Textarea rows={3} value={nodeDraft.description} onInput={(e) => setNodeDraft((draft) => ({ ...draft, description: e.currentTarget.value }))} />
      </label>
      <label class="block space-y-1 text-xs font-medium">
        {flowCopy.editor.type}
        <select
          class="h-9 w-full rounded-md border bg-card px-3 text-[13px]"
          value={nodeDraft.kind}
          onChange={(e) => setNodeDraft((draft) => ({ ...draft, kind: e.currentTarget.value as FlowNodeKind }))}
        >
          <option value="default">{flowCopy.editor.kind.default}</option>
          <option value="input">{flowCopy.editor.kind.input}</option>
          <option value="decision">{flowCopy.editor.kind.decision}</option>
          <option value="output">{flowCopy.editor.kind.output}</option>
        </select>
      </label>
    </>
  );
}

export function NodePopover({ panels, onSave, onDelete }: { panels: FlowPanels; onSave: () => void; onDelete: () => void }) {
  return (
    <Popover open={panels.nodeOpen} onOpenChange={panels.setNodeOpen}>
      <AnchorTrigger anchor={panels.editorAnchor} />
      <PopoverContent align="start" side="bottom" collisionPadding={12} class="w-80 p-4" onInteractOutside={panels.closeEditors}>
        <div class="mb-3 text-sm font-semibold">{flowCopy.editor.editNode}</div>
        <div class="space-y-3" onKeyDown={submitOnEnter(onSave)}>
          <NodeFields panels={panels} />
          {panels.editorError && <p class="text-xs text-destructive">{panels.editorError}</p>}
          <PopoverActions onDelete={onDelete} onCancel={() => panels.setNodeOpen(false)} onSave={onSave} />
        </div>
      </PopoverContent>
    </Popover>
  );
}

function EdgeFields({ draft, setEdgeDraft }: { draft: EdgeDraft; setEdgeDraft: FlowPanels['setEdgeDraft'] }) {
  return (
    <>
      <label class="block space-y-1 text-xs font-medium">
        {flowCopy.editor.label}
        <Input
          autoFocus
          value={draft.label}
          placeholder={flowCopy.editor.optionalHint}
          onInput={(e) => setEdgeDraft((draft) => draft && { ...draft, label: e.currentTarget.value })}
        />
      </label>
      <label class="flex items-center gap-2 text-xs">
        <input type="checkbox" checked={draft.animated} onChange={(e) => setEdgeDraft((draft) => draft && { ...draft, animated: e.currentTarget.checked })} />
        {flowCopy.editor.animate}
      </label>
    </>
  );
}

export function EdgePopover({ panels, onSave, onDelete }: { panels: FlowPanels; onSave: () => void; onDelete: () => void }) {
  const { edgeDraft, setEdgeDraft } = panels;
  // The popover keeps its content while it animates closed.
  const lastEdgeDraft = useRef(edgeDraft);
  if (edgeDraft) {
    lastEdgeDraft.current = edgeDraft;
  }

  const shownEdgeDraft = edgeDraft ?? lastEdgeDraft.current;

  return (
    <Popover open={!!edgeDraft} onOpenChange={(open) => !open && setEdgeDraft(null)}>
      <AnchorTrigger anchor={panels.editorAnchor} />
      <PopoverContent align="start" side="bottom" collisionPadding={12} class="w-72 p-4" onInteractOutside={panels.closeEditors}>
        <div class="mb-3 text-sm font-semibold">{flowCopy.editor.editConnection}</div>
        {shownEdgeDraft && (
          <div class="space-y-3" onKeyDown={submitOnEnter(onSave)}>
            <EdgeFields draft={shownEdgeDraft} setEdgeDraft={setEdgeDraft} />
            <PopoverActions onDelete={onDelete} onCancel={() => setEdgeDraft(null)} onSave={onSave} />
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
}
