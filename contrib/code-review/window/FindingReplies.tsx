import { Sparkles } from 'lucide-preact';
import { personaName } from '../../../src/feature-api/renderer';
import { Avatar } from '@/components/ui/avatar';
import type { PrivateNote } from '../common/types';
import { copy } from '../copy';
import { CommentMarkdown } from './CommentMarkdown';
import { PendingAnswerBubble } from './PendingAnswerBubble';

/** The private conversation under a finding: what you asked, what the agent answered, and an answer on its way. */
export function FindingReplies({ findingId, replies }: { findingId: string; replies: PrivateNote[] }) {
  const persona = personaName();

  return (
    <div class="border-t">
      {replies.map((reply) => {
        const isAgent = reply.role === 'assistant';

        return (
          <div key={reply.id} class="enter flex items-start gap-2.5 px-3 py-2.5 pl-10">
            <Avatar size="sm" name={copy.thread.you} tone={isAgent ? 'brand' : 'neutral'}>
              {isAgent ? <Sparkles size={11} /> : undefined}
            </Avatar>
            <div class="min-w-0 flex-1">
              <div class="text-xs font-semibold">{isAgent ? persona : copy.thread.you}</div>
              <div class="mt-0.5">
                <CommentMarkdown text={reply.body} />
              </div>
            </div>
          </div>
        );
      })}
      <PendingAnswerBubble answerKey={`note:${findingId}`} />
    </div>
  );
}
