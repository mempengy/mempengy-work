import { CircleHelp } from 'lucide-react';
import { type Block } from '@mempengy/shared/transcript';
import { cn } from '@/lib/utils';
import { useEnter } from './enter';
import { copy } from '@mempengy/themes/active';

/** Once answered (or skipped), a question stays in the transcript as a short summary. */
export function AskSummary({ b }: { b: Extract<Block, { kind: 'ask' }> }) {
  const enter = useEnter(b.id, 'enter-soft');

  if (b.status === 'pending') {
    return null;
  } // the live question floats above the composer instead

  const hasAnswers = b.status === 'answered' && !!b.answers?.length;

  return (
    <div className={cn(enter, 'rounded-xl border border-border/70 bg-muted/35 px-3.5 py-2.5 text-[13px] shadow-card')}>
      <div className="flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
        <CircleHelp size={12} className="shrink-0" />
        <span>{b.status === 'skipped' ? copy.chat.ask.skipped : copy.chat.ask.answered}</span>
      </div>
      {hasAnswers && (
        <div className="mt-1.5 space-y-1">
          {b.answers!.map((answer, i) => (
            <div key={i} className="flex gap-2.5">
              <span className="shrink-0 text-muted-foreground">{b.questions[i]?.header ?? copy.chat.ask.q}</span>
              <span className="min-w-0 select-text font-medium">{[...answer.selected, ...(answer.text ? [answer.text] : [])].join(', ') || '—'}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
