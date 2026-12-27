import { type Hat } from '@mempengy/shared/features/huddle/common/hats';
import { mentionedHats, mentionedMembers } from '@mempengy/shared/features/huddle/common/mentions';
import { askMessage, withAlsoAsked } from '@mempengy/shared/feature-api/shared';
import type { UserMessage } from '@mempengy/feature-api/main';
import type { HuddleService } from './service';
import type { HuddleStore } from './store';

export interface HuddleAddressingDeps {
  service: Pick<
    HuddleService,
    'say' | 'tell' | 'expectAnswer' | 'start' | 'addMember' | 'consult' | 'askInThread' | 'focusOf' | 'clearFocus' | 'mentionInComment'
  >;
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
      const isForExpertsOnly = huddle.status === 'running' && !hasAttachments && !this.isForPersona(text);
      const named = isForExpertsOnly ? mentionedMembers(text, this.deps.huddles.members(huddle.id)) : [];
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
    if (target) {
      void this.deps.service.consult(threadId, target, text);

      return true;
    }

    this.deps.service.clearFocus(threadId);

    return false;
  }

  private isForPersona(text: string): boolean {
    return mentionedMembers(text, [{ name: this.deps.personaName() }]).length > 0;
  }

  /**
   * With no Huddle session running: the one expert the text names, or the one the user is talking to when it names nobody. None when it
   * names several, or the facilitator: the facilitator takes a message that names it, and the experts named with it are brought in.
   */
  private expertAlone(threadId: string, text: string): string | undefined {
    if (this.isForPersona(text)) {
      return undefined;
    }

    const named = mentionedHats(text, this.deps.hatsOf(threadId));
    if (named.length) {
      return named.length === 1 ? named[0].id : undefined;
    }

    return this.deps.service.focusOf(threadId)?.hatId;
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
      service.expectAnswer(
        threadId,
        named.map((hat) => hat.name),
        text
      );

      return;
    }

    const members = huddles.members(huddle.id);
    const joining = named.filter((hat) => !members.some((member) => member.hatId === hat.id));
    for (const hat of joining) {
      void service.addMember(threadId, hat.id);
    }

    service.expectAnswer(
      threadId,
      joining.map((hat) => hat.name),
      text
    );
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

  /**
   * Each expert a comment names hears it and answers in the comment's thread. In a huddle, one that is not a member joins it. Without
   * one, each is asked alone, and a huddle starts only for one that cannot be. Returns the names asked.
   */
  onComment(threadId: string, commentId: number, text: string, pinned = ''): string[] {
    const { hats, members } = this.askedIn(threadId, text);
    const names = [...members, ...hats.map((hat) => hat.name)];
    if (this.deps.huddles.active(threadId)) {
      for (const hat of hats) {
        void this.deps.service.addMember(threadId, hat.id);
      }

      for (const name of names) {
        this.mention(threadId, name, { commentId, names });
      }

      return names;
    }

    for (const hat of hats) {
      this.askAlone(threadId, hat, { commentId, text, pinned, names });
    }

    return names;
  }

  private mention(threadId: string, name: string, { commentId, names }: { commentId: number; names: string[] }) {
    this.deps.service.mentionInComment(threadId, name, { commentId, others: names.filter((other) => other !== name) });
  }

  private askAlone(threadId: string, hat: Hat, { commentId, text, pinned, names }: { commentId: number; text: string; pinned: string; names: string[] }) {
    // An expert asked alone has not seen the comment, so it is told where it points.
    const asked = pinned ? `${text}\n${pinned}` : text;
    const others = names.filter((other) => other !== hat.name);
    void this.deps.service.askInThread(threadId, hat.id, withAlsoAsked(asked, others), commentId).then((handled) => {
      if (handled) {
        return;
      }

      // Another expert's question may have started a huddle already, or this one was removed and can only come back in one.
      if (this.deps.huddles.active(threadId)) {
        void this.deps.service.addMember(threadId, hat.id);
      } else {
        void this.deps.service.start(threadId, `@${hat.name} ${askMessage({ id: commentId, body: asked })}`, [hat.id]);
      }

      this.mention(threadId, hat.name, { commentId, names });
    });
  }
}
