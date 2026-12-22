import { pending, releasePending } from '@/attachments';
import { clearQuotes, quotes, withQuotes } from '@/quotes';
import { queueMessage, sendMessage } from '@/agent';
import { notice } from '@/state';
import { actOnMentions, clearFocus, consultExpert, directMembers, mayBeSolo, sayToMembers } from '../../huddle/mention';
import { focus } from '../../huddle/state';
import { copy } from '../../../../themes/active';

/** Sends what is in the composer, with its quotes and attachments, to whoever it is for. */
export function sendDraft(id: string | null, draft: string, isBusy: boolean) {
  const text = withQuotes(draft.trim(), quotes.value);
  const atts = pending.value.map((attached) => attached.att);
  // A message that names experts of a running huddle goes to them alone: they answer the user themselves, not through the facilitator.
  const direct = id ? directMembers(text, atts.length > 0) : [];
  // An attachment goes to the facilitator, so it ends a conversation with an expert.
  if (id && atts.length && focus.value) {
    clearFocus(id);
  }

  // With no huddle running, a message that names one expert of an earlier huddle is a follow-up to it alone: no new huddle, no facilitator.
  const solo = !!id && !direct.length && mayBeSolo(text, atts.length > 0);
  const deliver = () => {
    if (id) {
      void actOnMentions(id, text);
    }

    // While the agent works, or waits on the user, the message joins the queue: the run picks it up after its next step.
    if (isBusy) {
      if (!queueMessage(text, atts)) {
        return void (notice.value = copy.chat.errors.queueFull);
      }
    } else {
      void sendMessage(text, atts);
    }
  };

  if (id && direct.length) {
    sayToMembers(id, direct, text);
  } else if (id && solo) {
    void consultExpert(id, text, deliver);
  } else {
    deliver();
  }

  releasePending();
  clearQuotes();
}
