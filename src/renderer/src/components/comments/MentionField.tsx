import type { RefObject } from 'preact';
import { useRef, useState } from 'preact/hooks';
import { mentionedNames } from '../../../../shared/comment-rules';
import type { MentionEntry } from '@/chat-slots';
import { copy } from '../../../../themes/active';
import { personaName } from '../../state';
import { MentionMenu, type MenuPlacement } from '../chat/MentionMenu';
import { handleListKey } from '../chat/composer-keys';
import { useMentionEntries, useMentionNames } from './use-mentions';

type Props = {
  text: string;
  onText: (text: string) => void;
  field?: RefObject<HTMLTextAreaElement | null>;
  /** Cmd or Ctrl with Enter. */
  onSend: () => void;
  onCancel: () => void;
  menu?: MenuPlacement;
};

/** A comment's text box, with the @ menu, and who it will ask said under it. */
export function MentionField({ text, onText, field, onSend, onCancel, menu = 'inline' }: Props) {
  const own = useRef<HTMLTextAreaElement>(null);
  const ref = field ?? own;
  const [cursor, setCursor] = useState(text.length);
  const [pick, setPick] = useState(0);
  const [isClosed, setClosed] = useState(false);
  const entries = useMentionEntries(text.slice(0, cursor));
  const asked = mentionedNames(text, useMentionNames());
  const isOpen = !isClosed && entries.length > 0;
  const shownPick = Math.min(pick, entries.length - 1);

  const choose = (entry: MentionEntry) => {
    const before = entry.applyTo(text.slice(0, cursor));
    onText(before + text.slice(cursor));
    setCursor(before.length);
    setPick(0);
    requestAnimationFrame(() => {
      ref.current?.focus();
      ref.current?.setSelectionRange(before.length, before.length);
    });
  };

  const follow = () => setCursor(ref.current?.selectionStart ?? text.length);

  return (
    <div class="relative">
      <textarea
        ref={ref}
        rows={3}
        value={text}
        placeholder={copy.editor.comments.mentionHint(personaName())}
        class="w-full resize-none rounded-md border bg-background p-2 text-[13px] caret-primary outline-none transition-colors focus:border-foreground/30 dark:focus:border-highlight/25"
        onInput={(e) => {
          onText((e.target as HTMLTextAreaElement).value);
          setClosed(false);
          setPick(0);
          follow();
        }}
        onKeyUp={follow}
        onClick={follow}
        onKeyDown={(e) => {
          const isSend = e.key === 'Enter' && (e.metaKey || e.ctrlKey);
          const keys = { count: entries.length, setPick, onAccept: () => choose(entries[shownPick]), onDismiss: () => setClosed(true) };
          if (isOpen && !isSend && handleListKey(e, keys)) {
            e.stopPropagation(); // Escape closes the menu only, not what the field is in

            return;
          }

          if (e.key === 'Escape') {
            onCancel();
          } else if (isSend) {
            onSend();
          }
        }}
      />
      {isOpen && <MentionMenu placement={menu} items={entries} pick={shownPick} onHover={setPick} onPick={choose} />}
      {asked.length > 0 && <div class="mt-1 text-[11px] text-muted-foreground">{copy.editor.comments.willAsk(asked.join(', '))}</div>}
    </div>
  );
}
