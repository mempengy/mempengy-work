import { FileText, ListTodo, Search, Terminal } from 'lucide-react';
import { useRef, useState } from 'react';
import { settings } from '@/state';
import { usePaneMode } from '@/pane-context';
import { cn } from '@/lib/utils';
import type { ThreadMode } from '@mempengy/shared/events';
import { Mark } from '@mempengy/themes/active-visuals';
import { copy, theme } from '@mempengy/themes/active';
import type { ReactNode, RefObject } from 'react';
import { ProjectPicker } from './ProjectPicker';

export const SUGGESTIONS: Record<ThreadMode, { icon: typeof Search; label: string; hint: string; text: string }[]> = {
  work: [
    { icon: Search, label: copy.chat.suggestions.research.label, hint: copy.chat.suggestions.research.hint, text: copy.chat.suggestions.research.text },
    { icon: FileText, label: copy.chat.suggestions.document.label, hint: copy.chat.suggestions.document.hint, text: copy.chat.suggestions.document.text },
    { icon: ListTodo, label: copy.chat.suggestions.notes.label, hint: copy.chat.suggestions.notes.hint, text: copy.chat.suggestions.notes.text }
  ],
  code: [
    { icon: Search, label: copy.chat.suggestions.explain.label, hint: copy.chat.suggestions.explain.hint, text: copy.chat.suggestions.explain.text },
    { icon: Terminal, label: copy.chat.suggestions.fix.label, hint: copy.chat.suggestions.fix.hint, text: copy.chat.suggestions.fix.text },
    { icon: FileText, label: copy.chat.suggestions.tests.label, hint: copy.chat.suggestions.tests.hint, text: copy.chat.suggestions.tests.text }
  ]
};

const GREETINGS: Record<ThreadMode, ((name?: string) => string)[]> = copy.chat.greetings;

function pickGreeting(mode: ThreadMode, name?: string) {
  const pool = GREETINGS[mode];
  const pick = pool[Math.floor(Math.random() * pool.length)];

  return pick(name?.trim() || undefined);
}

/** A chat with no messages: a greeting, the project to work in, the composer (`children`) and a few ways to start. */
export function EmptyChat({
  id,
  scroller,
  onSuggestion,
  children
}: {
  id: string | null;
  scroller: RefObject<HTMLDivElement | null>;
  onSuggestion: (text: string) => void;
  children: ReactNode;
}) {
  const mode = usePaneMode();
  const [hop, setHop] = useState(0);
  const userName = settings.value?.profile.userName;
  // Keep the greeting steady if a new-chat draft (`null`) materializes into a thread ID; pick a fresh one for a different chat, mode, or user name.
  const greeting = useRef<{ id: string | null; mode: ThreadMode; userName: string | undefined; line: string } | null>(null);
  const isSameDraftMaterializing = greeting.current?.id === null && id !== null;
  if (
    !greeting.current ||
    greeting.current.mode !== mode ||
    greeting.current.userName !== userName ||
    (greeting.current.id !== id && !isSameDraftMaterializing)
  ) {
    greeting.current = { id, mode, userName, line: pickGreeting(mode, userName) };
  } else if (greeting.current.id !== id) {
    greeting.current = { ...greeting.current, id };
  }

  const welcomeLine = greeting.current.line;

  return (
    <div ref={scroller} className="scroll-y flex flex-1 flex-col items-center justify-center px-6 pb-[8vh] pt-4">
      <div className="relative flex w-full max-w-2xl flex-col items-center">
        <button
          type="button"
          aria-label={theme.brand.shortName}
          onClick={() => setHop((count) => count + 1)}
          className="enter group/mark relative mb-3 flex cursor-pointer flex-col items-center text-foreground transition-transform duration-300 ease-[var(--ease-spring)] hover:-rotate-2 hover:scale-[1.04] focus-visible:outline-none"
          style={{ '--d': '0ms' }}
        >
          <Mark key={hop} size={56} hop={hop > 0} />
          <span
            aria-hidden
            key={`s-${hop}`}
            className={cn('-mt-1 h-1.5 w-8 rounded-full bg-foreground/12 blur-[2px] dark:bg-scrim/45', hop > 0 && 'animate-[mark-shadow_0.44s_var(--ease)]')}
          />
        </button>
        <h1 className="enter text-center text-[26px] font-medium tracking-[-0.03em] text-foreground" style={{ '--d': '35ms' }}>
          {welcomeLine}
        </h1>
        <p className="enter mt-1 text-center text-[14px] text-muted-foreground" style={{ '--d': '60ms' }}>
          {mode === 'code' ? copy.chat.empty.askCode : copy.chat.empty.askWork}
        </p>

        <div className="enter mt-6 flex w-full items-center gap-2 px-1" style={{ '--d': '85ms' }}>
          <span className="text-xs text-muted-foreground">{mode === 'code' ? copy.chat.empty.workingIn : copy.chat.empty.project}</span>
          <ProjectPicker id={id} />
        </div>

        <div className="enter mt-2 w-full" style={{ '--d': '105ms' }}>
          {children}
        </div>

        <div className="mt-4 grid w-full grid-cols-1 gap-2 sm:grid-cols-3">
          {SUGGESTIONS[mode].map((suggestion, idx) => (
            <button
              key={suggestion.text}
              style={{ '--d': `${135 + idx * 35}ms` }}
              className="enter press group flex flex-col items-start gap-1.5 rounded-xl border bg-card/75 p-3 text-left shadow-card transition-colors hover:border-primary/30 hover:bg-card"
              onClick={() => onSuggestion(suggestion.text)}
            >
              <span className="grid size-7 place-items-center rounded-md bg-primary/10 text-primary transition-colors group-hover:bg-primary/15">
                <suggestion.icon size={14} />
              </span>
              <div className="min-w-0 w-full">
                <div className="truncate text-[13px] font-medium text-foreground">{suggestion.label}</div>
                <div className="mt-0.5 line-clamp-2 text-xs leading-relaxed text-muted-foreground">{suggestion.hint}</div>
              </div>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
