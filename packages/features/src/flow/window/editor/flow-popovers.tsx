import { useRef, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { Trash2 } from 'lucide-react';
import type { FlowNodeKind } from '@mempengy/shared/features/flow/common/flow';
import { copy } from '@mempengy/shared/feature-api/shared';
import { copy as flowCopy } from '@mempengy/shared/features/flow/copy';
import { Button } from '@mempengy/ui/components/ui/button';
import { Input } from '@mempengy/ui/components/ui/input';
import { Popover, PopoverContent, PopoverTrigger } from '@mempengy/ui/components/ui/popover';
import { Textarea } from '@mempengy/ui/components/ui/textarea';
import type { EdgeDraft, FlowPanels } from './use-flow-panels';

const submitOnEnter = (action: () => void) => (e: ReactKeyboardEvent) => {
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
        className="pointer-events-none absolute z-0 size-px opacity-0"
        style={{ left: anchor.x, top: anchor.y }}
      />
    </PopoverTrigger>
  );
}

/** The delete, cancel and save buttons at the foot of a popover. */
function PopoverActions({ onDelete, onCancel, onSave }: { onDelete: () => void; onCancel: () => void; onSave: () => void }) {
  return (
    <div className="flex justify-between gap-2 pt-2">
      <Button variant="danger" onClick={onDelete}>
        <Trash2 size={13} />
        {copy.common.delete}
      </Button>
      <div className="flex gap-2">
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
      <label className="block space-y-1 text-xs font-medium">
        {flowCopy.editor.label}
        <Input autoFocus value={nodeDraft.label} onChange={(e) => setNodeDraft((draft) => ({ ...draft, label: e.currentTarget.value }))} />
      </label>
      <label className="block space-y-1 text-xs font-medium">
        {flowCopy.editor.description}
        <Textarea rows={3} value={nodeDraft.description} onChange={(e) => setNodeDraft((draft) => ({ ...draft, description: e.currentTarget.value }))} />
      </label>
      <label className="block space-y-1 text-xs font-medium">
        {flowCopy.editor.type}
        <select
          className="h-9 w-full rounded-md border bg-card px-3 text-[13px]"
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
      <PopoverContent align="start" side="bottom" collisionPadding={12} className="w-80 p-4" onInteractOutside={panels.closeEditors}>
        <div className="mb-3 text-sm font-semibold">{flowCopy.editor.editNode}</div>
        <div className="space-y-3" onKeyDown={submitOnEnter(onSave)}>
          <NodeFields panels={panels} />
          {panels.editorError && <p className="text-xs text-destructive">{panels.editorError}</p>}
          <PopoverActions onDelete={onDelete} onCancel={() => panels.setNodeOpen(false)} onSave={onSave} />
        </div>
      </PopoverContent>
    </Popover>
  );
}

function EdgeFields({ draft, setEdgeDraft }: { draft: EdgeDraft; setEdgeDraft: FlowPanels['setEdgeDraft'] }) {
  return (
    <>
      <label className="block space-y-1 text-xs font-medium">
        {flowCopy.editor.label}
        <Input
          autoFocus
          value={draft.label}
          placeholder={flowCopy.editor.optionalHint}
          onChange={(e) => setEdgeDraft((draft) => draft && { ...draft, label: e.currentTarget.value })}
        />
      </label>
      <label className="flex items-center gap-2 text-xs">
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
      <PopoverContent align="start" side="bottom" collisionPadding={12} className="w-72 p-4" onInteractOutside={panels.closeEditors}>
        <div className="mb-3 text-sm font-semibold">{flowCopy.editor.editConnection}</div>
        {shownEdgeDraft && (
          <div className="space-y-3" onKeyDown={submitOnEnter(onSave)}>
            <EdgeFields draft={shownEdgeDraft} setEdgeDraft={setEdgeDraft} />
            <PopoverActions onDelete={onDelete} onCancel={() => setEdgeDraft(null)} onSave={onSave} />
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
}
