import { agentActor, agentIdOf, type Actor, type AgentEvent } from '@mempengy/shared/feature-api/shared';
import { huddleEventOf } from '@mempengy/shared/features/huddle/common/events';
import type { HuddleAnswer } from '@mempengy/shared/features/huddle/common/types';
import { huddleCopy } from '@mempengy/shared/features/huddle/copy';
import type { HuddleDelivery } from './delivery';
import { answerNotice, askedNotice, decisionNotice, type AskedQuestion, type Decision } from './prompts';
import type { NewQuestion, QuestionRow } from './question-store';
import type { HuddleContext } from './runtime';
import type { HuddleRow, MemberRow } from './store';

export type Asked = Pick<NewQuestion, 'header' | 'question' | 'options' | 'recommendation' | 'why'>;

/** Text as it is compared: letter case and spacing do not make a quote another one. */
const plainText = (text: string) => text.toLowerCase().replace(/\s+/g, ' ').trim();

const answerText = ({ selected, text }: HuddleAnswer) => [selected.join(', '), text?.trim()].filter(Boolean).join('. ');

/** What only the user can decide: experts and the facilitator ask, the user answers when they like, and the answer goes to all it concerns. */
export class HuddleQuestions {
  constructor(
    private readonly ctx: HuddleContext,
    private readonly delivery: HuddleDelivery
  ) {}

  private newMessage(from: Actor, to: string | null, body: string) {
    return { from, to, rootId: null, artifactId: null, quote: '', body, depth: 0 };
  }

  /** What the user has been asked in a huddle and has not answered. */
  openQuestions(huddleId: string): AskedQuestion[] {
    return this.ctx.deps.huddles.questions.open(huddleId).map(({ id, askedBy, question }) => ({ id, name: this.ctx.nameOf(askedBy), question }));
  }

  /** What the user has decided in a huddle, or has left to the experts. */
  decisions(huddleId: string): Decision[] {
    return this.ctx.deps.huddles.questions
      .list(huddleId)
      .filter(({ status }) => status === 'answered' || status === 'skipped')
      .map(({ question, answer }) => ({ question, answer }));
  }

  /**
   * Puts a question to the user, on a card and as a message in the chat. Nobody's run waits for the answer. `others` are the questions
   * that were open already.
   */
  askUser(threadId: string, asked: Asked): { id: number; others: AskedQuestion[] } {
    const huddle = this.askableHuddle(threadId);
    const askedBy: Actor = this.ctx.member(threadId) ? agentActor(threadId) : 'persona';
    const question = asked.question.trim();
    if (!question) {
      throw new Error('A question needs some text.');
    }

    if (asked.options.length === 1) {
      throw new Error('One option is not a choice. Give 2 to 4 options, or none for something the user types.');
    }

    const open = this.ctx.deps.huddles.questions.open(huddle.id);
    const mine = open.find((other) => other.askedBy === askedBy);
    if (mine) {
      throw new Error(
        `The user has not answered your last question yet: "${mine.question}". You can have one open at a time. Go on with what does not depend on the answers, and ask this one when that answer has come.`
      );
    }

    const others = this.openQuestions(huddle.id);
    const message = this.delivery.send(huddle.id, this.newMessage(askedBy, null, question), []);
    if (askedBy === 'persona') {
      // The bus shows only the members' messages.
      this.ctx.deps.emit?.(huddle.threadId, {
        type: 'huddle_post',
        from: askedBy,
        name: this.ctx.nameOf(askedBy),
        text: question,
        mentions: [],
        messageId: message.id
      });
    }

    const { id } = this.ctx.deps.huddles.questions.add({ ...asked, question, huddleId: huddle.id, askedBy, messageId: message.id });
    if (askedBy !== 'persona') {
      const notice = askedNotice({ id, name: this.ctx.nameOf(askedBy), question });
      this.delivery.send(huddle.id, this.newMessage('persona', huddle.threadId, notice), [], { quiet: [huddle.threadId] });
    }

    this.ctx.publish(huddle.id);

    return { id, others };
  }

  /** The user's answers from the card. One for a question that is no longer open is dropped. */
  answerQuestions(threadId: string, answers: HuddleAnswer[]) {
    const huddle = this.ctx.deps.huddles.active(threadId);
    for (const answer of huddle ? answers : []) {
      const question = this.ctx.deps.huddles.questions.get(answer.id);
      const text = answer.isSkipped ? '' : answerText(answer);
      if (question?.huddleId !== huddle!.id || question.status !== 'open' || (!text && !answer.isSkipped)) {
        continue;
      }

      this.ctx.deps.recordUser?.(threadId, text || huddleCopy.errors.yourJudgment, this.ctx.nameOf(question.askedBy));
      this.settleQuestion(huddle!, question, text);
    }
  }

  /**
   * The user answered in a chat message instead of on the card. Their words are looked up in the chat, after the question, so that no
   * agent can answer for them.
   */
  userAnswered(threadId: string, questionId: number, quote: string): QuestionRow {
    const huddle = this.ctx.huddleOf(threadId);
    const question = this.ctx.deps.huddles.questions.get(questionId);
    if (!huddle || !question || question.huddleId !== huddle.id || question.status !== 'open') {
      throw new Error(`There is no open question ${questionId}.`);
    }

    if (this.ctx.member(threadId) && question.askedBy !== agentActor(threadId)) {
      throw new Error('Only the one who asked, or the facilitator, can record the answer.');
    }

    if (!this.hasUserSaid(huddle.threadId, question, quote)) {
      throw new Error(
        'The user has not written those words since the question was asked. Quote their message exactly. If they have not answered, leave the question open.'
      );
    }

    this.settleQuestion(huddle, question, quote.trim(), threadId);

    return question;
  }

  /** Withdraws an open question asked by a member who is being removed, returning the withdrawn question if any. */
  withdrawFor(huddleId: string, member: MemberRow): QuestionRow | undefined {
    const asked = this.ctx.deps.huddles.questions.open(huddleId).find((question) => question.askedBy === agentActor(member.threadId));
    if (asked) {
      this.ctx.deps.huddles.questions.close(huddleId, 'withdrawn', asked.askedBy);
    }

    return asked;
  }

  /** Tells the facilitator that a removed member's open question was withdrawn. */
  announceWithdrawal(huddleId: string, threadId: string, memberName: string, asked: QuestionRow) {
    if (this.ctx.deps.huddles.active(threadId)) {
      const notice = `[Huddle] ${memberName} has left, and its question to the user is withdrawn: ${asked.question}`;
      this.delivery.send(huddleId, this.newMessage('persona', threadId, notice), [threadId]);
    }
  }

  private askableHuddle(threadId: string): HuddleRow {
    const huddle = this.ctx.huddleOf(threadId);
    if (!huddle || huddle.status === 'ended') {
      throw new Error('No Huddle session is running, so there is no card to ask on. Ask the user with the ask_user tool or in the chat.');
    }

    if (huddle.status === 'ending') {
      throw new Error(
        'The Huddle session is wrapping up, so the user is not asked any more. Say what is open in your note, and list what you settled for the user in assumptions.'
      );
    }

    return huddle;
  }

  /** The number of the message a saved event is, when it is a post on the floor. */
  private huddleMessageId(event: AgentEvent): number | undefined {
    const huddleEvent = huddleEventOf(event);

    return huddleEvent?.type === 'huddle_post' ? huddleEvent.messageId : undefined;
  }

  private hasUserSaid(chatId: string, question: QuestionRow, quote: string): boolean {
    const wanted = plainText(quote);
    const items = this.ctx.deps.transcriptOf?.(chatId) ?? [];
    const askedAt = items.findIndex((item) => item.kind !== 'user' && this.huddleMessageId(item.event) === question.messageId);

    return !!wanted && askedAt >= 0 && items.slice(askedAt + 1).some((item) => item.kind === 'user' && plainText(item.text).includes(wanted));
  }

  /**
   * Stores what the user said (nothing, when they leave it to the expert) and passes it on. The one who asked is woken, and so is the
   * facilitator, which knows whose work it changes. Experts at work read it at their next step; the others find it in their instructions.
   * `recordedBy` knows already.
   */
  private settleQuestion(huddle: HuddleRow, question: QuestionRow, answer: string, recordedBy?: string) {
    this.ctx.deps.huddles.questions.settle(question.id, answer ? 'answered' : 'skipped', answer);
    const userName = this.ctx.nameOf('user');
    const decision = { question: question.question, answer };
    const asker = agentIdOf(question.askedBy) ?? huddle.threadId;
    const isForFacilitator = asker === huddle.threadId;
    if (asker !== recordedBy) {
      this.delivery.send(huddle.id, this.newMessage('persona', asker, answerNotice(userName, decision, isForFacilitator)), [asker]);
    }

    if (!isForFacilitator && recordedBy !== huddle.threadId) {
      const notice = decisionNotice(userName, this.ctx.nameOf(question.askedBy), decision);
      this.delivery.send(huddle.id, this.newMessage('persona', huddle.threadId, notice), [huddle.threadId]);
    }

    this.ctx.publish(huddle.id);
  }
}
