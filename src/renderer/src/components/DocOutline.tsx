import { cn } from '@/lib/utils';
import { copy } from '../../../themes/active';

export interface Heading {
  id: string;
  level: number;
  text: string;
}

/** The document's headings. The one being read is marked. */
export function DocOutline({ headings, current, onPick }: { headings: Heading[]; current: string | null; onPick: (id: string) => void }) {
  const top = Math.min(...headings.map((h) => h.level));

  return (
    <nav aria-label={copy.editor.doc.contents}>
      {headings.map((h) => (
        <button
          key={h.id}
          title={h.text}
          aria-current={h.id === current || undefined}
          class={cn(
            'block w-full truncate rounded-md py-1 pr-2 text-left text-[13px] transition-colors hover:bg-accent',
            h.id === current ? 'bg-accent text-foreground' : 'text-muted-foreground'
          )}
          style={{ paddingLeft: 8 + (h.level - top) * 12 }}
          onClick={() => onPick(h.id)}
        >
          {h.text}
        </button>
      ))}
    </nav>
  );
}
