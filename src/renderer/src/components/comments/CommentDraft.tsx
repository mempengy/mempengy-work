import { Sparkles } from 'lucide-preact';
import type { RefObject } from 'preact';
import { personaName } from '../../state';
import { copy } from '../../../../themes/active';
import { Button } from '../ui/button';
import { Checkbox } from '../ui/checkbox';

type Props = {
  quote: string;
  text: string;
  field: RefObject<HTMLTextAreaElement | null>;
  isAsking: boolean;
  onText: (text: string) => void;
  onAsk: (isAsking: boolean) => void;
  onCancel: () => void;
  onAdd: () => void;
};

/** The field for a new comment on the quoted passage. */
export function CommentDraft({ quote, text, field, isAsking, onText, onAsk, onCancel, onAdd }: Props) {
  return (
    <>
      <div class="mb-1.5 line-clamp-2 border-l-2 border-primary/50 pl-2 text-[11px] text-muted-foreground">{quote}</div>
      <textarea
        ref={field}
        rows={3}
        value={text}
        placeholder={copy.editor.comments.placeholder}
        class="w-full resize-none rounded-md border bg-background p-2 text-[13px] caret-primary outline-none transition-colors focus:border-foreground/30 dark:focus:border-highlight/25"
        onInput={(e) => onText((e.target as HTMLTextAreaElement).value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            onCancel();
          }

          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
            onAdd();
          }
        }}
      />
      <div class="mt-1.5 flex items-center gap-1.5">
        <label class="flex min-w-0 flex-1 cursor-pointer select-none items-center gap-1.5 text-[11px] text-muted-foreground">
          <Checkbox checked={isAsking} onChange={(e) => onAsk((e.target as HTMLInputElement).checked)} />
          <Sparkles size={11} class="shrink-0" />
          <span class="truncate">{copy.editor.comments.askRespond(personaName())}</span>
        </label>
        <Button variant="ghost" size="sm" onClick={onCancel}>
          {copy.common.cancel}
        </Button>
        <Button size="sm" disabled={!text.trim()} onClick={onAdd}>
          {copy.editor.comments.comment}
        </Button>
      </div>
    </>
  );
}
