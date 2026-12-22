import { MAX_MEMBERS, type Hat } from '../../shared/huddle/hats';
import { mentionedHats, mentionedMembers } from '../../shared/huddle/mentions';
import { copy } from '../../themes/active';
import type { UserMessage } from '../run-hooks';
import type { HuddleService } from './service';
import type { HuddleStore } from './store';

export interface HuddleAddressingDeps {
  service: Pick<HuddleService, 'say' | 'tell' | 'start' | 'addMember' | 'consult' | 'focusOf' | 'clearFocus' | 'mentionInComment'>;
  huddles: Pick<HuddleStore, 'active' | 'members'>;
  /** Every expert a chat can name: the presets, the user's own and those hatched in it. */
  hatsOf: (threadId: string) => Hat[];
  personaName: () => string;
}

/** Who a message from the user is for, by the names in it and by who the user is talking to. */
export class HuddleAddressing {
  constructor(private deps: HuddleAddressingDeps) {}

  /**
   * Gives a message to experts who answer the user themselves. False when it is for the facilitator. An attachment always goes to the
   * facilitator, so a message with one is never taken.
   */
  takeMessage(threadId: string, { text, hasAttachments }: UserMessage): boolean {
    const huddle = this.deps.huddles.active(threadId);
    if (huddle) {
      const named = huddle.status === 'running' && !hasAttachments ? mentionedMembers(text, this.deps.huddles.members(huddle.id)) : [];
      if (named.length) {
        this.deps.service.say(
          threadId,
          named.map((member) => member.name),
          text
        );
      }

      return named.length > 0;
    }

    const target = hasAttachments ? undefined : this.expertAlone(threadId, text);
    if (target && this.deps.service.consult(threadId, target, text)) {
      return true;
    }

    this.deps.service.clearFocus(threadId);

    return false;
  }

  /**
   * With no Huddle session running: the one expert the text names, or the one the user is talking to when it names nobody. None when it
   * names several, or the facilitator.
   */
  private expertAlone(threadId: string, text: string): string | undefined {
    const named = mentionedHats(text, this.deps.hatsOf(threadId));
    if (named.length) {
      return named.length === 1 ? named[0].id : undefined;
    }

    const isForPersona = mentionedMembers(text, [{ name: this.deps.personaName() }]).length > 0;

    return isForPersona ? undefined : this.deps.service.focusOf(threadId)?.hatId;
  }

  /**
   * Before a message goes to the facilitator, the names in it act: an expert not in the huddle joins it (or starts one, with the message
   * as its goal), and one already in it hears the message too.
   */
  beforeMessage(threadId: string, { text }: UserMessage) {
    const { service, huddles } = this.deps;
    const named = mentionedHats(text, this.deps.hatsOf(threadId));
    if (!named.length) {
      return;
    }

    const huddle = huddles.active(threadId);
    if (!huddle) {
      service.start(
        threadId,
        text,
        named.map((hat) => hat.id)
      );

      return;
    }

    const members = huddles.members(huddle.id);
    const joining = named.filter((hat) => !members.some((member) => member.hatId === hat.id));
    // All of them or none: a message that is refused leaves the huddle as it was.
    if (members.length + joining.length > MAX_MEMBERS) {
      throw new Error(copy.system.huddle.tooMany(MAX_MEMBERS));
    }

    for (const hat of joining) {
      service.addMember(threadId, hat.id);
    }

    for (const member of members.filter((member) => named.some((hat) => hat.id === member.hatId))) {
      service.tell(threadId, member.name, text);
    }
  }

  /** Each member a comment names hears it in the huddle, and answers in the comment's thread. */
  onComment(threadId: string, commentId: number, text: string) {
    const huddle = this.deps.huddles.active(threadId);
    for (const member of huddle ? mentionedMembers(text, this.deps.huddles.members(huddle.id)) : []) {
      this.deps.service.mentionInComment(threadId, member.name, commentId);
    }
  }
}
