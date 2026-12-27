import { useMemo } from 'preact/hooks';
import { Markdown, personaName } from '../../../src/feature-api/renderer';

/** A comment or finding as Markdown, with a mention of the agent drawn bold and in the app's colour. */
export function CommentMarkdown({ text, isStreaming = false }: { text: string; isStreaming?: boolean }) {
  const persona = personaName();
  const mentions = useMemo(() => ({ [persona.toLowerCase()]: 'var(--primary)' }), [persona]);

  return (
    <div class="select-text text-[13.5px] leading-relaxed [&_.md]:text-[13.5px]">
      <Markdown text={text} streaming={isStreaming} mentions={mentions} />
    </div>
  );
}
