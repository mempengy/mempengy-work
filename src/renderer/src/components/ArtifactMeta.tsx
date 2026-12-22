import { useEffect, useState } from 'preact/hooks';
import { docList } from '@/docs';
import { actorName } from '@/state';
import { memberNames } from '../huddle/state';
import { ago, when } from '@/lib/format';
import { cn } from '@/lib/utils';
import { memberIdOf, type Actor } from '../../../shared/actor';
import { ActorMark } from '../huddle/components/huddle-messages';
import { Popover, PopoverContent, PopoverTrigger } from './ui/popover';
import { copy } from '../../../themes/active';

/** "Edited 5 min ago" goes stale on a quiet screen. */
function useMinute() {
  const [, tick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => tick((n) => n + 1), 60_000);

    return () => clearInterval(timer);
  }, []);
}

/** Who an artifact is by and when it was made and last changed, in one line. Clicking it shows the details. */
export function ArtifactMeta({
  docId,
  class: cls,
  align = 'start',
  side
}: {
  docId: number;
  class?: string;
  align?: 'start' | 'end';
  side?: 'top' | 'bottom';
}) {
  useMinute();
  const d = docList.value.find((x) => x.id === docId);
  if (!d?.editor) {
    return null;
  }

  const { author, editor } = d;
  const nameOf = (a: Actor, saved?: string) => actorName(a, saved);
  const authorText = author ? nameOf(author, d.authorName) : null;
  const editorText = nameOf(editor, d.editorName);
  const by = editor === 'user' ? 'you' : editorText;
  // The editor is named only when it is someone other than the author.
  const edited = copy.editor.meta.editedAgo(ago(d.updatedAt), editor === author ? '' : by);
  const rows: [string, string | null][] = [
    [copy.editor.meta.author, authorText],
    [copy.editor.meta.created, d.createdAt ? when(d.createdAt) : null],
    [copy.editor.meta.edited, when(d.updatedAt)],
    [copy.editor.meta.editedBy, editorText],
    [copy.editor.meta.version, String(d.version)]
  ];

  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={copy.editor.meta.details}
          class={cn('flex min-w-0 max-w-full items-center gap-1.5 rounded-md text-xs text-muted-foreground transition-colors hover:text-foreground', cls)}
        >
          {/* A member the chat no longer has (a fork) has a name but no avatar. */}
          {author && memberNames.value[memberIdOf(author) ?? ''] && <ActorMark actor={author} size={14} />}
          <span class="truncate">
            {[authorText, d.createdAt ? copy.editor.meta.createdAt(when(d.createdAt, false)) : null, edited].filter(Boolean).join(' · ')}
          </span>
        </button>
      </PopoverTrigger>
      <PopoverContent class="w-60 p-3" align={align} side={side} collisionPadding={8}>
        <dl class="grid grid-cols-[76px_1fr] gap-x-2 gap-y-1.5 text-xs">
          {rows.map(
            ([label, value]) =>
              value && (
                <>
                  <dt class="text-muted-foreground">{label}</dt>
                  <dd class="min-w-0 break-words">{value}</dd>
                </>
              )
          )}
        </dl>
      </PopoverContent>
    </Popover>
  );
}
