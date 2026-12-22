import { cn } from '@/lib/utils';
import { copy } from '../../../themes/active';

export interface Heading {
  id: string;
  level: number;
  text: string;
}

/** The document's headings. The one being read is marked. */
export function DocOutline({ headings, current, onPick }: { headings: Heading[]; current: string | null; onPick: (id: string) => void }) {
  const top = Math.min(...headings.map((heading) => heading.level));

  return (
    <nav aria-label={copy.editor.doc.contents}>
      {headings.map((heading) => (
        <button
          key={heading.id}
          title={heading.text}
          aria-current={heading.id === current || undefined}
          class={cn(
            'block w-full truncate rounded-md py-1 pr-2 text-left text-[13px] transition-colors hover:bg-accent',
            heading.id === current ? 'bg-accent text-foreground' : 'text-muted-foreground'
          )}
          style={{ paddingLeft: 8 + (heading.level - top) * 12 }}
          onClick={() => onPick(heading.id)}
        >
          {heading.text}
        </button>
      ))}
    </nav>
  );
}
