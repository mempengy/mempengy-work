import { useRef } from 'preact/hooks';
import { colorOf } from '../../actors/colors';
import { hatList, replying } from '../state';
import { MemberAvatar } from '../../actors/MemberAvatar';
import { copy } from '../../../../themes/active';

/** "A and 2 others are replying": the experts the user asked who have not answered yet. Plain text, no list; it folds away when nobody is left. */
export function ReplyingLine() {
  const names = replying.value;
  const kept = useKept(names);
  const shown = names.length ? names : kept;
  const [first, second] = shown;
  const several = shown.length === 2 ? copy.huddle.replying.two(second) : copy.huddle.replying.more(shown.length - 1);
  const text = shown.length === 1 ? copy.huddle.replying.one : several;

  return (
    <div
      class={`mx-auto grid w-full max-w-3xl transition-[grid-template-rows,opacity] duration-200 ease-[var(--ease)] ${names.length ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0'}`}
      aria-live="polite"
    >
      <div class="overflow-hidden">
        {shown.length > 0 && (
          <div class="mb-1.5 flex h-7 items-center gap-2 px-2 text-[13px] text-muted-foreground">
            <span class="flex shrink-0 items-center">
              {shown.slice(0, 3).map((name, i) => {
                const hat = hatList.value.find((candidate) => candidate.name === name);

                return (
                  <span key={name} class={`rounded-full ring-2 ring-background ${i ? '-ml-1.5' : ''}`}>
                    <MemberAvatar initials={hat?.initials ?? name.slice(0, 2)} color={colorOf(hat?.color ?? 2)} size={18} avatar={hat?.avatar} />
                  </span>
                );
              })}
            </span>
            <span class="min-w-0 truncate">
              <span class="font-medium text-foreground">{first}</span> {text}
            </span>
            <span class="flex shrink-0 gap-[3px]" aria-hidden="true">
              {[0, 1, 2].map((i) => (
                <span key={i} class="size-1 rounded-full bg-muted-foreground motion-safe:animate-pulse" style={{ animationDelay: `${i * 200}ms` }} />
              ))}
            </span>
          </div>
        )}
      </div>
    </div>
  );
}

/** The last non-empty list, so the line keeps its words while it folds away. */
function useKept(names: string[]): string[] {
  const ref = useRef<string[]>([]);
  if (names.length) {
    ref.current = names;
  }

  return ref.current;
}
