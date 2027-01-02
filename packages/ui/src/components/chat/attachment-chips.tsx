import { FileText, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { cachedThumbOf, sizeLabel, thumbOf, type Attachment } from '@/attachments';
import { cn } from '@/lib/utils';
import { Button } from '../ui/button';
import { copy } from '@mempengy/themes/active';

export function Thumb({ id, name, className: cls }: { id: string; name: string; className?: string }) {
  const [src, setSrc] = useState<string | null>(() => cachedThumbOf(id));
  useEffect(() => {
    const cached = cachedThumbOf(id);
    if (cached) {
      setSrc(cached);

      return;
    }

    void thumbOf(id).then(setSrc);
  }, [id]);

  return src ? <img src={src} alt={name} className={cn('object-cover', cls)} draggable={false} /> : <div className={cn('animate-pulse bg-muted', cls)} />;
}

function attachmentIcon(attachment: Attachment, preview?: string) {
  if (attachment.kind !== 'image') {
    return (
      <div className="grid size-8 shrink-0 place-items-center rounded-md bg-muted text-muted-foreground">
        <FileText size={15} />
      </div>
    );
  }

  return preview ? (
    <img src={preview} alt="" className="size-8 rounded-md object-cover" />
  ) : (
    <Thumb id={attachment.id} name={attachment.name} className="size-8 rounded-md" />
  );
}

export function AttachChip({ a, preview, onRemove }: { a: Attachment; preview?: string; onRemove?: () => void }) {
  return (
    <div className="enter-soft flex max-w-56 items-center gap-2 rounded-lg border bg-card py-1 pl-1 pr-2 text-xs shadow-card">
      {attachmentIcon(a, preview)}
      <div className="min-w-0 flex-1">
        <div className="truncate font-medium" title={a.name}>
          {a.name}
        </div>
        <div className="text-[11px] text-muted-foreground">{sizeLabel(a.size)}</div>
      </div>
      {onRemove && (
        <Button variant="ghost" size="icon-xs" className="text-foreground shrink-0" aria-label={copy.chat.attachments.remove(a.name)} onClick={onRemove}>
          <X size={12} />
        </Button>
      )}
    </div>
  );
}
