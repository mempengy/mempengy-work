import { Sparkles } from 'lucide-preact';
import { personaName } from '../../../src/feature-api/renderer';
import { Avatar } from '@/components/ui/avatar';
import { copy } from '../copy';
import { CommentMarkdown } from './CommentMarkdown';
import { pendingAnswers, streamingNoteDeltas } from './state';

function TypingDots() {
  return (
    <span class="inline-flex items-center gap-1" aria-hidden="true">
      {[0, 150, 300].map((delay) => (
        <span
          key={delay}
          class="size-1.5 rounded-full bg-muted-foreground/70 animate-[dot_1.2s_ease-in-out_infinite]"
          style={{ animationDelay: `${delay}ms` }}
        />
      ))}
    </span>
  );
}

/**
 * The agent's answer on its way, in the place it will land: the three dots while it thinks, then its words as they stream.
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
    <div class="enter flex items-start gap-2.5 p-3" role="status" aria-live="polite">
      <Avatar tone="brand">
        <Sparkles size={12} />
      </Avatar>
      <div class="min-w-0 flex-1">
        <div class="text-xs font-semibold">{persona}</div>
        <div class="mt-1">
          {streamed ? (
            <CommentMarkdown text={streamed} isStreaming />
          ) : (
            <span class="flex items-center gap-2 text-xs text-muted-foreground">
              <TypingDots />
              {copy.thread.isReplying(persona)}
            </span>
          )}
        </div>
      </div>
    </div>
  );
}
