import { personaName, Waiting } from '../../../src/feature-api/renderer';
import { copy } from '../copy';
import { CommentMarkdown } from './CommentMarkdown';
import { PengyMarkAvatar } from './PengyMarkAvatar';
import { pendingAnswers, streamingNoteDeltas } from './state';

/**
 * Pengy's answer on its way, in the place it will land: the breathing Waiting penguin while thinking, then its words as they stream.
 * Draws nothing when no answer is pending for this place.
 */
export function PendingAnswerBubble({ answerKey }: { answerKey: string }) {
  const answer = pendingAnswers.value.find((entry) => entry.key === answerKey);
  if (!answer) {
    return null;
  }

  const persona = personaName();
  const streamed = answer.noteId ? streamingNoteDeltas.value[answer.noteId] : undefined;

  return (
    <div class="cr-unfold-in flex items-start gap-2.5 p-3" role="status" aria-live="polite">
      <PengyMarkAvatar size="md" />
      <div class="min-w-0 flex-1">
        <div class="text-xs font-semibold">{persona}</div>
        <div class="mt-1">
          {streamed ? (
            <CommentMarkdown text={streamed} isStreaming />
          ) : (
            <span class="flex items-center gap-2 text-xs text-muted-foreground">
              <Waiting size={16} />
              {copy.thread.isReplying(persona)}
            </span>
          )}
        </div>
      </div>
    </div>
  );
}
