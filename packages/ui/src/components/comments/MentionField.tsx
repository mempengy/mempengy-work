import { ArrowUp } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type RefObject } from 'react';
import { mentionedNames } from '@mempengy/shared/comment-rules';
import type { MentionEntry } from '@/chat-slots';
import { cn } from '@/lib/utils';
import { copy } from '@mempengy/themes/active';
import { personaName } from '../../state';
import { MentionMenu } from '../chat/MentionMenu';
import { handleListKey } from '../chat/composer-keys';
import { fitHeight } from '../chat/fit-height';
import { Popover, PopoverAnchor, PopoverContent } from '../ui/popover';
import { useMentionEntries, useMentionNames } from './use-mentions';

type Props = {
  text: string;
  onText: (text: string) => void;
  field?: RefObject<HTMLTextAreaElement | null>;
  /** Cmd or Ctrl with Enter. */
  onSend: () => void;
  /** Escape. */
  onCancel: () => void;
  /** How many lines the box has before anything is typed. It grows with its text. */
  rows?: number;
  /** Names the send button in the box. Without it there is none, for a form that has its own buttons. */
  sendLabel?: string;
  /** In place of the hint about @ asking the agent. */
  placeholder?: string;
  /** No border or background of its own, for a box that is already inside a bordered field. */
  isBare?: boolean;
  /** Whether to say under the box who a mention will ask. False where the mention asks nobody, such as a comment posted elsewhere. */
  showAsked?: boolean;
  /** Only the agent can be mentioned, not the members of a huddle. */
  isPersonaOnly?: boolean;
  /** Puts the cursor in the box when it appears. */
  autoFocus?: boolean;
};

/** The arrow in the box that sends what is in it. */
function SendButton({ label, isReady, onClick }: { label: string; isReady: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      disabled={!isReady}
      className={cn(
        'm-1.5 flex size-6 shrink-0 items-center justify-center rounded-md transition-colors',
        isReady ? 'bg-primary text-primary-foreground' : 'text-muted-foreground/50'
      )}
      onClick={onClick}
    >
      <ArrowUp size={14} aria-hidden />
    </button>
  );
}

/** Puts the cursor in the box when it first appears, if asked to. */
function useFocusOnMount(ref: RefObject<HTMLTextAreaElement | null>, isEnabled: boolean): void {
  useEffect(() => {
    if (isEnabled) {
      ref.current?.focus();
    }
    // oxlint-disable-next-line react/exhaustive-deps
  }, []);
}

const BORDERED = 'rounded-md border bg-background transition-colors focus-within:border-foreground/30 dark:focus-within:border-highlight/25';

/** Under the box: who the mentions in it will ask. */
function AskedHint({ names, isBare }: { names: string[]; isBare: boolean }) {
  return names.length > 0 ? (
    <div className={cn('mt-1 text-[11px] text-muted-foreground', isBare && 'px-3 pb-2')}>{copy.editor.comments.willAsk(names.join(', '))}</div>
  ) : null;
}

/** The keys of the box: the list's own while the @ menu is open, then Escape to cancel and Cmd or Ctrl with Enter to send. */
function handleFieldKey(
  e: ReactKeyboardEvent,
  options: { keys: Parameters<typeof handleListKey>[1]; isOpen: boolean; onSend: () => void; onCancel: () => void }
) {
  const isSend = e.key === 'Enter' && (e.metaKey || e.ctrlKey);
  if (options.isOpen && !isSend && handleListKey(e, options.keys)) {
    e.stopPropagation(); // Escape closes the menu only, not what the field is in

    return;
  }

  if (e.key === 'Escape') {
    e.stopPropagation(); // Escape closes the field only, not the panel around it
    options.onCancel();
  } else if (isSend) {
    options.onSend();
  }
}

/** A comment's text box, with the @ menu, and who it will ask said under it. */
export function MentionField({
  text,
  onText,
  field,
  onSend,
  onCancel,
  rows = 3,
  sendLabel,
  placeholder,
  isBare = false,
  showAsked = true,
  isPersonaOnly = false,
  autoFocus = false
}: Props) {
  const own = useRef<HTMLTextAreaElement>(null);
  const ref = field ?? own;
  const [cursor, setCursor] = useState(text.length);
  const [pick, setPick] = useState(0);
  const [isClosed, setClosed] = useState(false);
  const entries = useMentionEntries(text.slice(0, cursor), isPersonaOnly);
  const names = useMentionNames();
  const asked = mentionedNames(text, isPersonaOnly ? names.slice(0, 1) : names);
  const isOpen = !isClosed && entries.length > 0;
  const shownPick = Math.min(pick, entries.length - 1);
  useLayoutEffect(() => fitHeight(ref.current!), [ref, text]);
  useFocusOnMount(ref, autoFocus);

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

  const keys = { count: entries.length, setPick, onAccept: () => choose(entries[shownPick]), onDismiss: () => setClosed(true) };
  const follow = () => setCursor(ref.current?.selectionStart ?? text.length);

  return (
    <Popover open={isOpen}>
      <PopoverAnchor asChild>
        <div className={cn('flex items-end', !isBare && BORDERED)}>
          <textarea
            ref={ref}
            rows={rows}
            value={text}
            placeholder={placeholder ?? copy.editor.comments.mentionHint(personaName())}
            className="block min-w-0 flex-1 resize-none bg-transparent px-2.5 py-2 text-[13px] leading-5 caret-primary outline-none"
            onChange={(e) => {
              onText((e.target as HTMLTextAreaElement).value);
              setClosed(false);
              setPick(0);
              follow();
            }}
            onKeyUp={follow}
            onClick={follow}
            onKeyDown={(e) => handleFieldKey(e, { keys, isOpen, onSend, onCancel })}
          />
          {sendLabel && <SendButton label={sendLabel} isReady={!!text.trim()} onClick={onSend} />}
        </div>
      </PopoverAnchor>
      {/* Drawn outside the card, which would cut it off. The field keeps the focus. */}
      <PopoverContent
        side="top"
        avoidCollisions={false}
        collisionPadding={8}
        className="w-(--radix-popover-trigger-width) p-0"
        onOpenAutoFocus={(e) => e.preventDefault()}
      >
        <MentionMenu placement="popover" items={entries} pick={shownPick} onHover={setPick} onPick={choose} />
      </PopoverContent>
      {showAsked && <AskedHint names={asked} isBare={isBare} />}
    </Popover>
  );
}
