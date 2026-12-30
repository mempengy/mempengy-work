import { placeOf } from '../state/library';
import { signal } from '@preact/signals-react';
import { useState } from 'react';
import type { ThreadRow } from '@mempengy/shared/ipc';
import { api } from '@/api';
import { renderSurface } from '@/surface';
import { save as saveDownload } from './downloads';
import { Button } from './ui/button';
import { Checkbox } from './ui/checkbox';
import { Modal } from './ui/dialog';
import { copy } from '@mempengy/themes/active';

/** The chat the export dialog is open for, or null when it is closed. */
export const exportTarget = signal<ThreadRow | null>(null);

/** What an export file holds, and what it leaves out. */
function ExportContents() {
  return (
    <>
      <div>
        <p className="font-medium">{copy.editor.export.included}</p>
        <ul className="mt-1 list-disc space-y-0.5 pl-5 text-muted-foreground">
          <li>{copy.editor.export.messagesLine}</li>
          <li>{copy.editor.export.replies}</li>
          <li>{copy.editor.export.toolLine}</li>
          <li>{copy.editor.export.errors}</li>
          <li>{copy.editor.export.attachments}</li>
        </ul>
      </div>
      <div>
        <p className="font-medium">{copy.editor.export.notIncluded}</p>
        <ul className="mt-1 list-disc space-y-0.5 pl-5 text-muted-foreground">
          <li>{copy.editor.export.noContents}</li>
          <li>{copy.editor.export.noSubagents}</li>
        </ul>
      </div>
    </>
  );
}

/** Says what an export file holds, lets the user add the reasoning, then asks where to save it. */
export function ExportDialog() {
  const target = exportTarget.value;
  const [reasoning, setReasoning] = useState(false);
  const [toolCalls, setToolCalls] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const close = () => {
    exportTarget.value = null;
    setError('');
  };

  const save = async () => {
    if (!target) {
      return;
    }

    setBusy(true);
    setError('');
    try {
      if (renderSurface() === 'web' || !!placeOf(target.id)) {
        const exported = await api.threads.exportMarkdown(target.id, { reasoning, toolCalls });
        saveDownload(new Blob([exported.content], { type: 'text/markdown' }), exported.filename);
        close();
      } else {
        const path = await api.threads.export(target.id, { reasoning, toolCalls });
        if (path) {
          close();
        } // null: the user cancelled the save dialog, so stay here
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={!!target}
      onOpenChange={(isOpen) => !isOpen && close()}
      title={copy.editor.export.title}
      description={target ? copy.editor.export.saved(target.title) : ''}
    >
      <div className="space-y-3 text-[13px]">
        <ExportContents />
        <label className="flex cursor-default items-start gap-2 rounded-md border bg-muted/30 p-2.5">
          <Checkbox className="mt-0.5" checked={reasoning} onChange={(e) => setReasoning((e.target as HTMLInputElement).checked)} />
          <span>
            <span className="font-medium">{copy.editor.export.reasoning}</span>
            <span className="block text-xs text-muted-foreground">{copy.editor.export.reasoningDetail}</span>
          </span>
        </label>
        <label className="flex cursor-default items-start gap-2 rounded-md border bg-muted/30 p-2.5">
          <Checkbox className="mt-0.5" checked={toolCalls} onChange={(e) => setToolCalls((e.target as HTMLInputElement).checked)} />
          <span>
            <span className="font-medium">{copy.editor.export.tools}</span>
            <span className="block text-xs text-muted-foreground">{copy.editor.export.toolsDetail}</span>
          </span>
        </label>
        {error && <p className="text-xs text-destructive">{error}</p>}
      </div>
      <div className="mt-4 flex justify-end gap-2">
        <Button variant="ghost" onClick={close}>
          {copy.common.cancel}
        </Button>
        <Button disabled={busy} onClick={() => void save()}>
          {copy.editor.export.choose}
        </Button>
      </div>
    </Modal>
  );
}
