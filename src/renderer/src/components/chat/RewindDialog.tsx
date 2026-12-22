import type { RewindPreview } from '../../../../shared/ipc';
import { cn } from '@/lib/utils';
import { shortPath } from '@/state';
import { Button } from '../ui/button';
import { Modal } from '../ui/dialog';
import { copy } from '../../../../themes/active';

const WORD = { A: 'restored', D: 'deleted', M: 'reverted' } as const;

/** Asks what a rewind should do with the files the chat changed since that message. */
export function RewindDialog({ preview, onChoose }: { preview: RewindPreview | null; onChoose: (choice: 'files' | 'chat' | null) => void }) {
  return (
    <Modal
      open={!!preview}
      onOpenChange={(o) => !o && onChoose(null)}
      title={copy.chat.rewind.title}
      description={copy.chat.rewind.changed(preview?.files.length ?? 0)}
    >
      <ul class="max-h-64 space-y-0.5 overflow-auto rounded-md border bg-muted/30 p-1.5 text-[13px]">
        {preview?.files.map((f) => (
          <li key={f.path} class="flex items-center gap-2 px-1.5 py-0.5">
            <span class="min-w-0 flex-1 truncate" title={f.path}>
              {shortPath(f.path)}
            </span>
            <span class={cn('text-xs', f.status === 'D' ? 'text-destructive' : 'text-muted-foreground')}>{WORD[f.status]}</span>
          </li>
        ))}
      </ul>
      {preview?.skipped?.map((dir) => (
        <p key={dir} class="mt-3 text-xs text-warning">
          {copy.chat.rewind.missing(dir)}
        </p>
      ))}
      <p class="mt-3 text-xs text-muted-foreground">{copy.chat.rewind.warning}</p>
      <div class="mt-4 flex justify-end gap-2">
        <Button variant="ghost" onClick={() => onChoose(null)}>
          {copy.common.cancel}
        </Button>
        <Button variant="outline" onClick={() => onChoose('chat')}>
          {copy.chat.rewind.conversationOnly}
        </Button>
        <Button onClick={() => onChoose('files')}>{copy.chat.rewind.both}</Button>
      </div>
    </Modal>
  );
}
