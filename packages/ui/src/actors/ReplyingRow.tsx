import { usePaneThreadId } from '@/pane-context';
import { useRef } from 'preact/hooks';
import { cn } from '@/lib/utils';
import { copy } from '@mempengy/themes/active';
import type { Look } from '../chat-slots';
import { MemberAvatar } from './MemberAvatar';
import { ProfilePopover, profileForName } from './ProfilePopover';

/** "A and 2 others are replying", with their faces. Plain text, no list; it folds away when nobody is left. */
export function ReplyingRow({ people, class: className }: { people: Look[]; class?: string }) {
  const threadId = usePaneThreadId();
  const kept = useKept(people);
  const shown = people.length ? people : kept;
  const [first, second] = shown;
  const several = shown.length === 2 ? copy.agents.replying.two(second?.name) : copy.agents.replying.more(shown.length - 1);
  const text = shown.length === 1 ? copy.agents.replying.one : several;

  return (
    <div
      class={cn(
        'grid w-full transition-[grid-template-rows,opacity] duration-200 ease-[var(--ease)]',
        people.length ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0',
        className
      )}
      aria-live="polite"
    >
      <div class="overflow-hidden">
        {shown.length > 0 && (
          <div class="mb-1.5 flex h-7 items-center gap-2 px-2 text-[13px] text-muted-foreground">
            <span class="flex shrink-0 items-center">
              {shown.slice(0, 3).map((person, i) => (
                <span key={person.name} class={`rounded-full ring-2 ring-background ${i ? '-ml-1.5' : ''}`}>
                  <ProfilePopover profile={profileForName(person.name, threadId)} class="flex rounded-full">
                    <MemberAvatar initials={person.initials} color={person.color} size={18} avatar={person.avatar} />
                  </ProfilePopover>
                </span>
              ))}
            </span>
            <span class="min-w-0 truncate">
              <ProfilePopover profile={profileForName(first.name, threadId)} class="font-medium text-foreground">
                {first.name}
              </ProfilePopover>{' '}
              {text}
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

/** The last non-empty list, so the row keeps its words while it folds away. */
function useKept(people: Look[]): Look[] {
  const ref = useRef<Look[]>([]);
  if (people.length) {
    ref.current = people;
  }

  return ref.current;
}
