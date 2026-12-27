import type { ComponentChildren } from 'preact';
import { Markdown } from '../Markdown';
import { useStickToBottom } from '../ui/motion';
import { Calm } from './enter';
import { copy } from '../../../../themes/active';

type ScrollRef = ReturnType<typeof useStickToBottom<HTMLDivElement>>['ref'];

/**
 * The frame of a read-only trace: a head, the scrolling transcript that follows the newest block while pinned to the bottom, and an optional bar under it.
 * A sub-agent's tab and an expert's tab both draw their blocks inside it, so they look and scroll the same.
 * `calm` is the block id up to which blocks appear without the entrance animation (Infinity: all of them).
 * `ready` is false while the transcript is still loading, so that it opens at the bottom rather than scrolling there.
 */
export function RunTrace({
  header,
  calm,
  ready,
  bottom,
  children
}: {
  header: ComponentChildren;
  calm: number;
  ready: boolean;
  bottom?: ComponentChildren;
  children: (scrollRef: ScrollRef) => ComponentChildren;
}) {
  const { ref } = useStickToBottom<HTMLDivElement>(null, ready);

  return (
    <div class="flex h-full flex-col">
      {header}
      <div ref={ref} class="scroll-y min-h-0 flex-1">
        <Calm.Provider value={calm}>
          <div class="flex flex-col gap-4 px-6 py-5">{children(ref)}</div>
        </Calm.Provider>
      </div>
      {bottom}
    </div>
  );
}

/** What the sub-agent or expert reported when it finished. */
export function ReportCard({ text }: { text: string }) {
  return (
    <div class="rounded-lg border bg-card p-4">
      <div class="mb-1.5 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">{copy.chat.trace.reportedBack}</div>
      <div class="select-text text-[13px]">
        <Markdown text={text} />
      </div>
    </div>
  );
}
