import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { cn } from '@/lib/utils';
import { splitMentions } from '@mempengy/shared/comment-rules';
import { copy } from '@mempengy/themes/active';
import { ProfilePopover, profileForName } from '../../actors/ProfilePopover';
import { Markdown } from '../Markdown';

/** The words of a comment, cut to a few lines until asked for. An agent's are Markdown; the user's are shown as typed. */
export function CommentBody({ body, names, isMarkdown }: { body: string; names: string[]; isMarkdown: boolean }) {
  const content = useRef<HTMLDivElement>(null);
  const [isLong, setLong] = useState(false);
  const [isExpanded, setExpanded] = useState(false);
  const mentionColors = useMemo(() => {
    const colors: Record<string, string> = {};
    for (const name of names) {
      const profile = profileForName(name);
      if (profile) {
        colors[name.toLowerCase()] = profile.color;
      }
    }

    return colors;
  }, [names]);

  // Measured again when the width changes the number of lines.
  useLayoutEffect(() => {
    const element = content.current!;
    const measure = () => setLong(element.scrollHeight > element.clientHeight + 1);
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    measure();

    return () => observer.disconnect();
  }, [body]);

  return (
    <>
      <div
        ref={content}
        className={cn(
          'select-text text-[13px]',
          !isExpanded && 'line-clamp-6',
          !isExpanded && isLong && '[mask-image:linear-gradient(to_bottom,black_65%,transparent)]',
          !isMarkdown && 'whitespace-pre-wrap'
        )}
      >
        {isMarkdown ? (
          <Markdown text={body} mentions={mentionColors} />
        ) : (
          splitMentions(body, names).map((piece, i) => {
            if (!piece.isMention) {
              return piece.text;
            }

            const profile = profileForName(piece.text.slice(1));

            return profile ? (
              <ProfilePopover key={i} profile={profile} className="inline rounded-sm bg-primary/10 px-0.5 font-medium text-primary hover:underline">
                {piece.text}
              </ProfilePopover>
            ) : (
              <span key={i} className="rounded-sm bg-primary/10 px-0.5 font-medium text-primary">
                {piece.text}
              </span>
            );
          })
        )}
      </div>
      {(isLong || isExpanded) && (
        <button
          type="button"
          className="mt-0.5 text-[12px] font-medium text-primary hover:underline"
          aria-expanded={isExpanded}
          onClick={(e) => {
            e.stopPropagation();
            setExpanded(!isExpanded);
          }}
        >
          {isExpanded ? copy.editor.comments.showLess : copy.editor.comments.showMore}
        </button>
      )}
    </>
  );
}
