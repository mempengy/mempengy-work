import { useEffect, useRef } from 'preact/hooks';
import { copy } from '../../../../themes/active';
import { Button } from '../ui/button';
import type { MenuPlacement } from '../chat/MentionMenu';
import { MentionField } from './MentionField';

type Props = {
  quote: string;
  text: string;
  menu?: MenuPlacement;
  onText: (text: string) => void;
  onCancel: () => void;
  onAdd: () => void;
};

/** The field for a new comment on the quoted passage. */
export function CommentDraft({ quote, text, menu, onText, onCancel, onAdd }: Props) {
  const field = useRef<HTMLTextAreaElement>(null);
  // autoFocus does nothing for a field added after the page loaded, and typing would then replace the selected text.
  useEffect(() => field.current?.focus({ preventScroll: true }), []);

  return (
    <>
      <div class="mb-1.5 line-clamp-2 border-l-2 border-primary/50 pl-2 text-[11px] text-muted-foreground">{quote || copy.editor.comments.selectFirst}</div>
      <MentionField text={text} field={field} menu={menu} onText={onText} onSend={onAdd} onCancel={onCancel} />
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
