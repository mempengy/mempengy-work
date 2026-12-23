import type { RefObject } from 'preact';
import { copy } from '../../../../themes/active';
import { Button } from '../ui/button';
import { MentionField } from './MentionField';

type Props = {
  quote: string;
  text: string;
  field?: RefObject<HTMLTextAreaElement | null>;
  onText: (text: string) => void;
  onCancel: () => void;
  onAdd: () => void;
};

/** The field for a new comment on the quoted passage. */
export function CommentDraft({ quote, text, field, onText, onCancel, onAdd }: Props) {
  return (
    <>
      <div class="mb-1.5 line-clamp-2 border-l-2 border-primary/50 pl-2 text-[11px] text-muted-foreground">{quote || copy.editor.comments.selectFirst}</div>
      <MentionField text={text} field={field} onText={onText} onSend={onAdd} onCancel={onCancel} />
      <div class="mt-1.5 flex items-center justify-end gap-1.5">
        <Button variant="ghost" size="sm" onClick={onCancel}>
          {copy.common.cancel}
        </Button>
        <Button size="sm" disabled={!quote || !text.trim()} onClick={onAdd}>
          {copy.editor.comments.comment}
        </Button>
      </div>
    </>
  );
}
