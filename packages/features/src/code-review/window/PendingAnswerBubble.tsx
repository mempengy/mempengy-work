import { cn, personaName, Waiting } from '@mempengy/feature-api/renderer';
import { copy } from '@mempengy/shared/features/code-review/copy';
import { CommentMarkdown } from './CommentMarkdown';
import { PengyMarkAvatar } from './PengyMarkAvatar';
import { pendingAnswers, streamingNoteDeltas } from './state';

/**
 * Pengy's answer on its way, in the place it will land: the breathing Waiting penguin while thinking, then its words as they stream.
 * Draws nothing when no answer is pending for this place.
 */
export function PendingAnswerBubble({ answerKey, isIndented = false }: { answerKey: string; isIndented?: boolean }) {
  const answer = pendingAnswers.value.find((entry) => entry.key === answerKey);
  if (!answer) {
    return null;
  }

  const persona = personaName();
  const streamed = answer.noteId ? streamingNoteDeltas.value[answer.noteId] : undefined;

  return (
    <div className={cn('cr-unfold-in flex items-start gap-2.5', isIndented ? 'px-3 py-2.5 pl-11' : 'p-3')} role="status" aria-live="polite">
      {streamed ? (
        <PengyMarkAvatar size={isIndented ? 'sm' : 'md'} />
      ) : (
        <span
          className={cn(
            'grid shrink-0 place-items-center rounded-full border border-primary/25 bg-primary/10 text-foreground',
            isIndented ? 'size-5' : 'size-6'
          )}
          aria-hidden="true"
        >
          <Waiting size={isIndented ? 13 : 15} />
        </span>
      )}
      <div className="min-w-0 flex-1">
        <div className="text-[13px] font-semibold">{persona}</div>
        <div className="mt-0.5">
          {streamed ? (
            <CommentMarkdown text={streamed} isStreaming />
          ) : (
            <span className="text-[13px] text-muted-foreground">{copy.thread.isReplying(persona)}</span>
          )}
        </div>
      </div>
    </div>
  );
}
