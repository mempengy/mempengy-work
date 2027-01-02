import { personaName } from '@mempengy/feature-api/renderer';
import { Avatar } from '@mempengy/ui/components/ui/avatar';
import type { PrivateNote } from '@mempengy/shared/features/code-review/common/types';
import { copy } from '@mempengy/shared/features/code-review/copy';
import { CollapsibleMarkdown } from './CollapsibleMarkdown';
import { PengyMarkAvatar } from './PengyMarkAvatar';
import { PendingAnswerBubble } from './PendingAnswerBubble';
import { isFresh } from './relativeTime';

/** The private conversation under a finding: what you asked, what Pengy answered, and an answer on its way. */
export function FindingReplies({ findingId, replies }: { findingId: string; replies: PrivateNote[] }) {
  const persona = personaName();

  return (
    <div className="border-t">
      {replies.map((reply) => {
        const isAgent = reply.role === 'assistant';

        return (
          <div key={reply.id} className={`flex items-start gap-2.5 px-3 py-2.5 pl-11 ${isFresh(reply.createdAt) ? 'cr-unfold-in' : ''}`}>
            {isAgent ? <PengyMarkAvatar size="sm" /> : <Avatar size="sm" name={copy.thread.you} tone="neutral" />}
            <div className="min-w-0 flex-1">
              <div className="text-[13px] font-semibold">{isAgent ? persona : copy.thread.you}</div>
              <div className="mt-0.5">
                <CollapsibleMarkdown text={reply.body} collapsedHeight={160} />
              </div>
            </div>
          </div>
        );
      })}
      <PendingAnswerBubble answerKey={`note:${findingId}`} isIndented />
    </div>
  );
}
