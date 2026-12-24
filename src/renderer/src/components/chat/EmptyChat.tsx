import { FileText, ListTodo, Search, Terminal } from 'lucide-preact';
import { useMemo, useState } from 'preact/hooks';
import { settings } from '@/state';
import { usePaneMode } from '@/pane-context';
import { cn } from '@/lib/utils';
import type { ThreadMode } from '../../../../shared/events';
import { Setup } from './composer-parts';
import { Mark } from '../../../../themes/active-visuals';
import { copy, theme } from '../../../../themes/active';
import type { ComponentChildren, RefObject } from 'preact';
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
  children: ComponentChildren;
}) {
  const mode = usePaneMode();
  const [hop, setHop] = useState(0);
  const userName = settings.value?.profile.userName;
  // oxlint-disable-next-line react/exhaustive-deps -- `id` and the mode pick a new greeting on purpose
  const welcomeLine = useMemo(() => pickGreeting(mode, userName), [id, mode, userName]);

  return (
    <div ref={scroller} class="scroll-y flex flex-1 flex-col items-center justify-center px-6 pb-[8vh] pt-4">
      <div class="relative flex w-full max-w-2xl flex-col items-center">
        <button
          type="button"
          aria-label={theme.brand.shortName}
          onClick={() => setHop((count) => count + 1)}
          class="enter group/mark relative mb-3 flex cursor-pointer flex-col items-center text-foreground transition-transform duration-300 ease-[var(--ease-spring)] hover:-rotate-2 hover:scale-[1.04] focus-visible:outline-none"
          style={{ '--d': '0ms' }}
        >
          <Mark key={hop} size={56} hop={hop > 0} />
          <span
            aria-hidden
            key={`s-${hop}`}
            class={cn('-mt-1 h-1.5 w-8 rounded-full bg-foreground/12 blur-[2px] dark:bg-scrim/45', hop > 0 && 'animate-[mark-shadow_0.44s_var(--ease)]')}
          />
        </button>
        <h1 class="enter text-center text-[26px] font-medium tracking-[-0.03em] text-foreground" style={{ '--d': '35ms' }}>
          {welcomeLine}
        </h1>
        <p class="enter mt-1 text-center text-[14px] text-muted-foreground" style={{ '--d': '60ms' }}>
          {mode === 'code' ? copy.chat.empty.askCode : copy.chat.empty.askWork}
        </p>

        <div class="enter mt-6 flex w-full items-center gap-2 px-1" style={{ '--d': '85ms' }}>
          <span class="text-xs text-muted-foreground">{mode === 'code' ? copy.chat.empty.workingIn : copy.chat.empty.project}</span>
          <ProjectPicker id={id} />
        </div>

        <div class="enter mt-2 w-full" style={{ '--d': '105ms' }}>
          {children}
        </div>

        <Setup class="mt-3 mb-0 w-full max-w-2xl" />

        <div class="mt-4 grid w-full grid-cols-1 gap-2 sm:grid-cols-3">
          {SUGGESTIONS[mode].map((suggestion, idx) => (
            <button
              key={suggestion.text}
              style={{ '--d': `${135 + idx * 35}ms` }}
              class="enter press group flex flex-col items-start gap-1.5 rounded-xl border bg-card/75 p-3 text-left shadow-card transition-colors hover:border-primary/30 hover:bg-card"
              onClick={() => onSuggestion(suggestion.text)}
            >
              <span class="grid size-7 place-items-center rounded-md bg-primary/10 text-primary transition-colors group-hover:bg-primary/15">
                <suggestion.icon size={14} />
              </span>
              <div class="min-w-0 w-full">
                <div class="truncate text-[13px] font-medium text-foreground">{suggestion.label}</div>
                <div class="mt-0.5 line-clamp-2 text-xs leading-relaxed text-muted-foreground">{suggestion.hint}</div>
              </div>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
