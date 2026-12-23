import { MAX_MEMBERS, type Hat } from '../../shared/huddle/hats';
import { mentionedHats, mentionedMembers } from '../../shared/huddle/mentions';
import { askMessage, withAlsoAsked } from '../../shared/comment-asks';
import { copy } from '../../themes/active';
import type { UserMessage } from '../run-hooks';
import type { HuddleService } from './service';
import type { HuddleStore } from './store';

export interface HuddleAddressingDeps {
  service: Pick<HuddleService, 'say' | 'tell' | 'start' | 'addMember' | 'consult' | 'askInThread' | 'focusOf' | 'clearFocus' | 'mentionInComment'>;
  huddles: Pick<HuddleStore, 'active' | 'members'>;
  /** Every expert a chat can name: the presets, the user's own and those hatched in it. */
  hatsOf: (threadId: string) => Hat[];
  personaName: () => string;
  /** Whether the user has the huddle switched on. */
  isEnabled: () => boolean;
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

  /** The experts a comment names, those in the huddle first by the name they have there. */
  private askedIn(threadId: string, text: string): { hats: Hat[]; members: string[] } {
    // Switched off, a comment offers no experts, so a name typed by hand asks none either.
    if (!this.deps.isEnabled()) {
      return { hats: [], members: [] };
    }

    const huddle = this.deps.huddles.active(threadId);
    const members = huddle ? this.deps.huddles.members(huddle.id) : [];
    const inHuddle = mentionedMembers(text, members);
    const hats = mentionedHats(text, this.deps.hatsOf(threadId)).filter((hat) => !members.some((member) => member.hatId === hat.id));

    return { hats, members: inHuddle.map((member) => member.name) };
  }

  /** Throws when the experts a comment would bring into the huddle do not fit in it. */
  checkComment(threadId: string, text: string) {
    const huddle = this.deps.huddles.active(threadId);
    const joining = this.askedIn(threadId, text).hats.length;
    if ((huddle ? this.deps.huddles.members(huddle.id).length : 0) + joining > MAX_MEMBERS) {
      throw new Error(copy.system.huddle.tooMany(MAX_MEMBERS));
    }
  }

  /**
   * Each expert a comment names hears it and answers in the comment's thread. In a huddle, one that is not a member joins it. Without
   * one, each is asked alone, and a huddle starts only for one that cannot be. Returns the names asked.
   */
  onComment(threadId: string, commentId: number, text: string): string[] {
    const { hats, members } = this.askedIn(threadId, text);
    const names = [...members, ...hats.map((hat) => hat.name)];
    if (this.deps.huddles.active(threadId)) {
      for (const hat of hats) {
        this.deps.service.addMember(threadId, hat.id);
      }

      for (const name of names) {
        this.mention(threadId, name, { commentId, names });
      }

      return names;
    }

    for (const hat of hats) {
      this.askAlone(threadId, hat, { commentId, text, names });
    }

    return names;
  }

  private mention(threadId: string, name: string, { commentId, names }: { commentId: number; names: string[] }) {
    this.deps.service.mentionInComment(threadId, name, { commentId, others: names.filter((other) => other !== name) });
  }

  private askAlone(threadId: string, hat: Hat, { commentId, text, names }: { commentId: number; text: string; names: string[] }) {
    const others = names.filter((other) => other !== hat.name);
    if (this.deps.service.askInThread(threadId, hat.id, withAlsoAsked(text, others), commentId)) {
      return;
    }

    // Another expert's question may have started a huddle already, or this one was removed and can only come back in one.
    if (this.deps.huddles.active(threadId)) {
      this.deps.service.addMember(threadId, hat.id);
    } else {
      this.deps.service.start(threadId, `@${hat.name} ${askMessage({ id: commentId, body: text })}`, [hat.id]);
    }

    this.mention(threadId, hat.name, { commentId, names });
  }
}
