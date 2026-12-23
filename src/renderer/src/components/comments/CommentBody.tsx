import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import { cn } from '@/lib/utils';
import { splitMentions } from '../../../../shared/comment-rules';
import { copy } from '../../../../themes/active';
import { Markdown } from '../Markdown';

/** An agent's Markdown with each mention as a link of the kind Markdown draws as a mention. */
const linkMentions = (text: string, names: string[]) =>
  splitMentions(text, names)
    .map((piece) => (piece.isMention ? `[${piece.text}](#mention:${encodeURIComponent(piece.text.slice(1))})` : piece.text))
    .join('');

/** The words of a comment, cut to a few lines until asked for. An agent's are Markdown; the user's are shown as typed. */
export function CommentBody({ body, names, isMarkdown }: { body: string; names: string[]; isMarkdown: boolean }) {
  const content = useRef<HTMLDivElement>(null);
  const [isLong, setLong] = useState(false);
  const [isExpanded, setExpanded] = useState(false);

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
      <div ref={content} class={cn('select-text text-[13px]', !isExpanded && 'line-clamp-6', !isMarkdown && 'whitespace-pre-wrap')}>
        {isMarkdown ? (
          <Markdown text={linkMentions(body, names)} />
        ) : (
          splitMentions(body, names).map((piece, i) =>
            piece.isMention ? (
              <span key={i} class="rounded-sm bg-primary/10 px-0.5 font-medium text-primary">
                {piece.text}
              </span>
            ) : (
              piece.text
            )
          )
        )}
      </div>
      {(isLong || isExpanded) && (
        <button
          type="button"
          class="mt-0.5 text-[12px] font-medium text-primary hover:underline"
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
