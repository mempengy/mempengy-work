import { ReplyingRow } from '../../../../src/renderer/src/actors/ReplyingRow';
import { lookNamed } from '../members';
import { replyingOf } from '../state';

/** The experts the user asked who have not answered yet, over the composer. */
export function ReplyingLine({ threadId }: { threadId: string | null }) {
  return <ReplyingRow class="mx-auto max-w-3xl" people={replyingOf(threadId).map((name) => lookNamed(name, threadId))} />;
}
