import { Clock } from 'lucide-preact';
import { copy } from '../../../../themes/active';
import { ReplyingRow } from '../../actors/ReplyingRow';
import { personaLook } from '../../actors/looks';
import { chatSlots, type Look } from '../../chat-slots';
import { personaName } from '../../state';
import type { AskStatus } from './ask-status';

const lookFor = (name: string): Look | undefined => (name === personaName() ? personaLook() : chatSlots.members?.lookNamed(name));

/** Who is replying in a thread, shown as the chat shows it, and who has yet to start. */
export function ThreadActivity({ statuses }: { statuses: AskStatus[] }) {
  const replying = statuses.filter((status) => !status.isQueued).map((status) => lookFor(status.name)!);
  const queued = statuses.filter((status) => status.isQueued).map((status) => status.name);

  return (
    <>
      <ReplyingRow people={replying} />
      {queued.length > 0 && (
        <div class="mb-1.5 flex items-center gap-2 px-2 text-[11px] text-muted-foreground" aria-live="polite">
          <Clock size={11} aria-hidden />
          {copy.editor.comments.queued(queued.join(', '))}
        </div>
      )}
    </>
  );
}
