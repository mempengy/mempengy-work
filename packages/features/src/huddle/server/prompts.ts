import type { Actor } from '@mempengy/shared/feature-api/shared';
import { SILENT_MARKER } from '@mempengy/feature-api/main';
import type { MessageRow } from './store';

/** Which of the user's messages are for the facilitator, so it must not answer them with silence. */
const MEANT_FOR_YOU =
  "the user's message is meant for you: it names you, asks about the Huddle session or its experts, or asks you to do something with them, in the chat or in a comment";

/** The one time the facilitator speaks while it routes: the user spoke to it, and hears from it before it acts. */
export const REPLY_FIRST = `When ${MEANT_FOR_YOU}, reply before you act. First write one or two sentences saying what you will do and why, then call the tools in the same turn, the huddle_hatch tool included. Say what you intend, not that it is done: some calls wait for the user to approve. For a comment, write it with the artifact_comment_reply tool in that thread before the other calls. Afterwards write nothing more, unless something did not go as you said, such as a refused approval or a failed step: then say so in one sentence.`;

/** Said after a call that routes: silence, unless the facilitator skipped the reply it owes. */
export const REPLY_IF_MISSED = `Write no text about it. The one exception: ${MEANT_FOR_YOU}, and you have not replied yet. Then say in one sentence what you did.`;

/**
 * Added after what the Huddle session sends the facilitator: it moderates, so most of the time it has nothing to say. Written for
 * small models: an ordered list of cases with one action each, and no quoted examples of bad messages, which they tend to copy.
 */
export const MODERATOR_HINT = `[Huddle] You are the moderator. The [Huddle] messages above are updates for you, not requests for a reply. Your default reply is exactly ${SILENT_MARKER} and nothing else: the app hides it, so the chat stays quiet.
The one exception: ${REPLY_FIRST}
Take the first case that fits:
1. The user's message in the chat answers a question that is still open for them: call the huddle_user_answered tool with that question's number, then reply ${SILENT_MARKER}. Never answer such a question yourself.
2. The user asked you something you have not answered: answer it, or send it to the right expert with the huddle_tell tool (answer_in_chat true) and reply ${SILENT_MARKER}.
3. An expert is blocked, or needs something from another expert: call the huddle_tell tool (answer_in_chat false), then reply ${SILENT_MARKER}. If the one it needs is not in the Huddle session, call the huddle_add tool only if its answer could change the verdict or a decision (the huddle_experts tool gives its id), then reply ${SILENT_MARKER}.
4. Experts disagree and cannot settle it, or the work has left the goal. If the goal or an answer of the user already settles it: write the decision in one or two sentences, then send it to each expert it affects with the huddle_tell tool (answer_in_chat false), because the experts do not see what you write in the chat. If it does not, the decision is the user's: call the huddle_ask_user tool with each side as an option, and tell no expert which side is right. Then reply ${SILENT_MARKER}.
5. The goal is met and every expert has weighed in: call the huddle_end tool, then reply ${SILENT_MARKER}.
6. Anything else, such as experts still working or one of several finishing: call no tool and reply ${SILENT_MARKER}.
All text you write is posted in the chat. Write only a decision or an answer; a question for the user goes through the huddle_ask_user tool. Apart from the reply before you act, if your text would say who is working, what happens next or what you are doing, reply ${SILENT_MARKER} instead.`;

/**
 * The last line of every message an expert gets: which tool to answer with, or that no answer is wanted. An expert that is not told
 * answers everything in the Huddle chat, also what the chat did not see.
 */
export const HOW_TO_ANSWER = {
  firstTake: 'How to answer: read the documents, then call the huddle_post tool once with your first take, in one or two sentences.',
  onCall: 'How to answer: do not answer. Call no tool and write nothing now.',
  room: 'How to answer: this was posted in the Huddle chat, so answer with the huddle_post tool, in one or two sentences. If you have nothing new to add, do not answer.',
  user: 'How to answer: call the huddle_post tool yourself (plain text replies are not shown in the chat); the facilitator is not part of this exchange. If it needs work, say so at once in one line, then do it and post the short result.',
  followUp: 'How to answer: call the huddle_post tool once, and keep it short. Plain text replies are not shown in the chat.',
  privateTask:
    'How to answer: do not answer. This message is private: the Huddle chat did not see it. Do what it says and go on with your work. Do not call the huddle_post tool to reply to it or to confirm it. Call the huddle_post tool only if the message asks you to post, or later when you have a result the whole room needs.',
  privateForChat:
    'How to answer: call the huddle_post tool with your answer, because it belongs in the Huddle chat. Write the answer itself, and do not mention this message: the chat did not see it. If it needs work, say so at once in one line, then do it and post the short result.',
  question: (threadId: number) =>
    `How to answer: call the huddle_reply tool with thread_id ${threadId}, not the huddle_post tool. If the answer needs work, reply at once in one line, then again with the result.`,
  threadReply: (threadId: number) =>
    `How to answer: if something is still open, call the huddle_reply tool with thread_id ${threadId}, not the huddle_post tool. If it is settled, do not answer.`,
  comment: (commentId: number) =>
    `How to answer: call the artifact_comment_reply tool with id ${commentId} (at most three sentences, with no preamble), not the huddle_post tool.`,
  decided: 'How to answer: do not answer. Go on with your work on the basis of this, and correct what you wrote if it says otherwise.',
  resumed: 'How to answer: do not answer. Go on with your work, and do not call the huddle_post tool to say that you are back.',
  wrapUp:
    'How to answer: call the huddle_done tool. Call the huddle_post tool before it only if the others still need a link to your document or an open disagreement from you.'
} as const;

/** What the Huddle session says to a member in its own voice. */
export const WRAP_UP = `[Huddle] Wrapping up. Finish the edit you are making, then call the huddle_done tool with a one-line note, and with what you settled for the user in assumptions. Start nothing new.\n${HOW_TO_ANSWER.wrapUp}`;
export const RESUMED = `[Huddle] Resumed. Continue where you stopped.\n${HOW_TO_ANSWER.resumed}`;

/**
 * The facilitator's own message to one expert. The chat does not show it; `isForChat` when the expert's answer belongs there, and
 * `commentId` when it belongs in that comment thread.
 */
export function facilitatorMessage(name: string, body: string, isForChat: boolean, commentId?: number): string {
  const privately = isForChat ? HOW_TO_ANSWER.privateForChat : HOW_TO_ANSWER.privateTask;

  return `[Huddle] Private message from ${name}, the facilitator (not shown in the Huddle chat):\n${body}\n${commentId === undefined ? privately : HOW_TO_ANSWER.comment(commentId)}`;
}

interface CommentMention {
  name: string;
  commentId: number;
  quote: string;
  body: string;
  /** Where on a slide the comment points; empty elsewhere. */
  pinned?: string;
}

/** What a member is told when another one names it in a comment thread. */
export function commentMention({ name, commentId, quote, body, pinned }: CommentMention): string {
  return `[Huddle] ${name} mentioned you in comment thread #${commentId} on "${quote.slice(0, 200)}": ${body}\n${pinned ? `${pinned}\n` : ''}${HOW_TO_ANSWER.comment(commentId)}`;
}

/** Marks the list of open comments, which the facilitator gets once in a Huddle session. */
export const OPEN_COMMENTS_HEADING = 'Open comments the experts started';

/** The open comments, after the last report: the facilitator decides which of them another expert should still answer. */
export function openCommentsNote(lines: string[]): string {
  return `${OPEN_COMMENTS_HEADING} (this list comes once):\n${lines.join('\n')}\nLeaving a comment open is normal: it goes into the final report as still open. Send one on only if another expert's answer could change the verdict or a decision, with the huddle_tell tool and its comment_id, so that the expert replies in that thread.`;
}

/** What the facilitator alone is told when a member finishes while others are still working. */
export function finishNotice(name: string, status: 'done' | 'blocked', note: string): string {
  const state = status === 'blocked' ? 'is blocked' : 'has finished';

  return `[Huddle] ${name} ${state} (not shown in the chat): ${note}`;
}

/** What the facilitator is told when the last member finishes: the Huddle session stays open for this one turn, or until the user has answered. */
export function allFinishedNotice(name: string, status: 'done' | 'blocked', note: string, openQuestions: AskedQuestion[] = []): string {
  if (openQuestions.length) {
    return `${finishNotice(name, status, note)}\nEvery expert has now finished, but the user has not answered yet:\n${questionLines(openQuestions)}\nThe Huddle session stays open until they do. Do not answer for them and do not call the huddle_end tool: reply ${SILENT_MARKER}, and their answer wakes you.`;
  }

  return `${finishNotice(name, status, note)}\nEvery expert has now finished. If something one of them raised needs another expert, send it with the huddle_tell tool. Otherwise call the huddle_end tool. If you do neither, the Huddle session closes when your turn ends.`;
}

/** Told to the facilitator once, when every expert asked for a first take has given it or stopped without one. */
export const FIRST_TAKES_IN = `[Huddle] All first takes are in. If experts disagree on something the goal or an answer of the user settles, or one is heading the wrong way, tell each one it affects with the huddle_tell tool. If they disagree on something only the user can settle, ask with the huddle_ask_user tool. Call an on-call expert if one is needed now. Otherwise reply ${SILENT_MARKER}.`;

/** A question to the user, as prompts name it. */
export interface AskedQuestion {
  id: number;
  name: string;
  question: string;
}

/** A question the user has dealt with. `answer` is empty when they left it to the experts. */
export interface Decision {
  question: string;
  answer: string;
}

const questionLines = (questions: AskedQuestion[]) => questions.map(({ id, name, question }) => `- question ${id}, from ${name}: ${question}`).join('\n');

const decisionLines = (decisions: Decision[]) =>
  decisions.map(({ question, answer }) => `- ${question} ${answer ? `Answer: ${answer}` : 'The user left this to the expert who asked.'}`).join('\n');

/** Tells the facilitator, without waking it, what an expert asked the user. */
export function askedNotice({ id, name, question }: AskedQuestion): string {
  return `[Huddle] ${name} asked the user a question on a card in the chat (question ${id}): ${question}\nIt is for the user, not for you: do not answer it or pass it on. If the user answers it in a chat message instead, call the huddle_user_answered tool.`;
}

/** What the one who asked hears when the user has answered, or has left it to them. */
export function answerNotice(userName: string, { question, answer }: Decision, isForFacilitator: boolean): string {
  const outcome = answer
    ? `answered your question "${question}": ${answer}`
    : `leaves your question "${question}" to your judgment. Go with your recommendation.`;
  if (isForFacilitator) {
    return `[Huddle] ${userName} ${outcome}\nTell each expert it affects with the huddle_tell tool (answer_in_chat false).`;
  }

  const record = answer ? '' : ' List it in the assumptions argument of the huddle_done tool.';

  return `[Huddle] ${userName} ${outcome}${record}\n${HOW_TO_ANSWER.decided}`;
}

/** What the facilitator hears about an answer to an expert: that expert knows, and another one's work may rest on it too. */
export function decisionNotice(userName: string, name: string, { question, answer }: Decision): string {
  return `[Huddle] ${userName} ${answer ? `answered ${name}'s question "${question}": ${answer}` : `left ${name}'s question "${question}" to ${name}`}\n${name} has been told. If this changes what another expert has done or is doing, tell that expert with the huddle_tell tool (answer_in_chat false).`;
}

/** The facilitator may not end a Huddle session over the user's head. */
export const waitingForUser = (questions: AskedQuestion[]) =>
  `The Huddle session cannot end yet: the user has not answered.\n${questionLines(questions)}\nThey see the question already, so do not mention it and do not answer for them. End your turn now with ${SILENT_MARKER}: their answer wakes you.`;

/** The last lines of a member's instructions: what the work is for and what the user has said about it. Read at each run, so it holds the latest. */
export function standingIntent(goal: string, decisions: Decision[], openQuestions: AskedQuestion[]): string {
  return [
    `The goal the user approved. Everything you do serves it:\n${goal}`,
    decisions.length ? `What the user has decided. Follow it, also where you would have advised otherwise:\n${decisionLines(decisions)}` : '',
    openQuestions.length
      ? `Questions the user has not answered yet. Do not ask them again, and do not treat them as settled:\n${questionLines(openQuestions)}`
      : ''
  ]
    .filter(Boolean)
    .join('\n\n');
}

/** An expert as others are told of it. */
export interface ExpertLine {
  name: string;
  short: string;
}

const expertList = (experts: ExpertLine[]) => experts.map(({ name, short }) => `- ${name}${short ? `: ${short}` : ''}`).join('\n');

/**
 * Who else there is, for a member's instructions, and what it can do about each. Names and fields only, so a first take stays blind.
 * `isOver` is a member answering after its Huddle session closed, which has no teammates any more.
 */
export function expertRoster({ teammates, others, isOver }: { teammates: ExpertLine[]; others: ExpertLine[]; isOver: boolean }): string {
  const inside = teammates.length
    ? `The other experts in this Huddle session. Reach one with @ and its full name, or with the huddle_ask tool:\n${expertList(teammates)}`
    : '';
  const howToGet = isOver
    ? 'If one of them should weigh in, give the user its full name: they can ask it with @.'
    : 'They are not here, so @ does not reach them. If the answer of one could change the outcome, ask the facilitator for it by its full name, in one line with the huddle_post tool.';

  const outside = others.length ? `Experts not in this Huddle session. ${howToGet}\n${expertList(others)}` : '';

  return [inside, outside].filter(Boolean).join('\n\n');
}

/**
 * The user's follow-up to an expert after its Huddle session closed. It is a question, not a task: one short answer, and the documents
 * stay as they are unless the user asks for a change.
 */
export function consultRequest(userName: string, body: string, recentChat?: string): string {
  const context = recentChat
    ? `\n\nRecent chat since you last spoke (for context — do not re-answer earlier questions):\n${recentChat}\n\n${userName} now says to you:`
    : ` ${userName} says to you:`;

  return `[Huddle] The Huddle session is over and you are answering a follow-up on your own.${context}\n${body}\nThis is a question, not a task: read the documents if you need to, but do not edit them, add comments or call the huddle_done tool. If your answer shows a document should change, name the changes in a line or two and say they can ask you to apply them. If the user asks for a Huddle session, or the answer needs other experts, you cannot start one yourself: call the huddle_suggest tool so the facilitator proposes it, and tell the user in one line with the huddle_post tool.\n${HOW_TO_ANSWER.followUp}`;
}

/**
 * The user's comment to an expert outside a Huddle session. The answer belongs under the comment, where it was asked, so nothing goes to
 * the chat.
 */
export function commentRequest({ userName, personaName, commentId, body }: { userName: string; personaName: string; commentId: number; body: string }): string {
  return `[Huddle] ${userName} mentioned you in comment thread #${commentId} on a document:\n${body}\nRead the thread with the artifact_comments tool first. This is a question, not a task: read the documents if you need to, but do not edit them. If the comment asks for a change, say in your reply what you would change, and that ${userName} can ask ${personaName} to apply it.\n${HOW_TO_ANSWER.comment(commentId)}`;
}

/** Appends recent room context to a direct user message during a running huddle, when the expert missed other exchanges. */
export function sayWithContext(body: string, recentChat?: string): string {
  if (!recentChat) {
    return body;
  }

  return `${body}\n\nRecent chat since you last spoke (for context — do not re-answer earlier questions):\n${recentChat}`;
}

/** Note given to the facilitator when the user returns to the main chat after consulting experts. */
export function facilitatorCatchUpNote(userName: string, recentChat: string): string {
  return `[Huddle] Recent follow-up chat between ${userName} and experts since your last turn (for context — do not re-answer earlier questions):\n${recentChat}`;
}

/**
 * What the main chat is told once the Huddle session is closed: what each expert reported, and anything it had not yet read from the floor.
 * Its answer is an ordinary reply in the chat, outside the Huddle session.
 */
export function summaryRequest(
  reports: { name: string; status: string; note: string; assumptions?: string[] }[],
  unread: string[],
  { decisions = [], unanswered = [] }: { decisions?: Decision[]; unanswered?: AskedQuestion[] } = {}
): string {
  const assumed = reports.flatMap((report) => (report.assumptions ?? []).map((assumption) => `- ${report.name}: ${assumption}`));
  const lines = reports.map((report) => `- ${report.name}${report.status === 'blocked' ? ' (blocked)' : ''}: ${report.note || 'no closing note'}`);

  return [
    '[Huddle] The Huddle session has ended and the experts have left. The result goes to the user as a final report in a document, not in the chat.',
    unread.length ? `Messages from the floor you had not read yet:\n${unread.join('\n\n')}` : '',
    `What each expert reported at the end:\n${lines.join('\n') || '- nobody'}`,
    decisions.length ? `What the user decided:\n${decisionLines(decisions)}` : '',
    assumed.length ? `What experts settled for the user, who has not confirmed it:\n${assumed.join('\n')}` : '',
    unanswered.length ? `Questions the user did not answer:\n${questionLines(unanswered)}` : '',
    'Write the summary as a Docs artifact: read the Huddle session\'s documents and comments with the artifact_list, artifact_read and artifact_comments tools, then make the report with the artifact_create tool (a new title, for example the Huddle session\'s goal in a few words, followed by "final report"). Give it these headings, and leave out one that would be empty: Recommendations (what the experts conclude and advise), Decided by you (only what the user decided, as listed above), Assumed, please confirm (what experts settled for the user, and anything the documents treat as settled that the user did not decide), Still open (each question the user did not answer, each disagreement, with who holds which view and why, each comment left open that matters, and any expert a member asked for that did not join), Next. Add a short section per expert only if it holds something the headings do not, and link the documents the experts wrote with [[doc:<id>|<title>]]. Then reply in the chat with one short sentence and the link to the report as [[doc:<id>|<title>]] on its own line. Do not restate the report in the chat, and use no tools beyond those named here.'
  ]
    .filter(Boolean)
    .join('\n\n');
}

/**
 * How a waiting message reads to its recipient. Messages the Huddle session wrote itself already start with [Huddle] and are sent as they are;
 * a member's or the user's words get a line saying who said them, and an expert is told how to answer. `isForMember` is false for the
 * facilitator, which gets its own reminder instead, and for messages quoted as background.
 */
export function formatMessage(message: MessageRow, nameOf: (actor: Actor) => string, isForMember = false): string {
  if (message.from === 'persona') {
    return message.body;
  }

  const name = nameOf(message.from as Actor);
  const ending = (howToAnswer: string) => (isForMember ? `\n${howToAnswer}` : '');
  if (message.from === 'user') {
    return `[Huddle] ${name} says to you:\n${message.body}${ending(HOW_TO_ANSWER.user)}`;
  }

  if (message.rootId !== null) {
    return `[Huddle] ${name} replied in thread ${message.rootId}:\n${message.body}${ending(HOW_TO_ANSWER.threadReply(message.rootId))}`;
  }

  if (message.to !== null) {
    return `[Huddle] ${name} asks you in thread ${message.id}${message.quote ? ` about "${message.quote}"` : ''}:\n${message.body}${ending(HOW_TO_ANSWER.question(message.id))}`;
  }

  return `[Huddle] ${name} posted in the Huddle chat:\n${message.body}${ending(HOW_TO_ANSWER.room)}`;
}

/**
 * Settled with the user before a Huddle session is proposed: experts who start on a vague goal spend tokens on the wrong question. The
 * answers go into the goal, because an expert's brief carries nothing else from the chat.
 */
export const SCOPE_FIRST =
  'Scope first. Before you hatch experts or call the huddle_start tool, separate what the user or a document has said from what you would have to assume. Look at four things: the decision or output wanted, who or what it is for, how far along it is, and the fixed constraints (such as budget, deadline or audience). Read the documents the request is about if you have not. Your own guess is not an answer, however likely it seems. If the verdict could come out differently depending on something you would have to assume, call the ask_user tool, the most important questions first. Put questions that do not depend on each other in one call. When an answer opens a new question that could change the verdict or the experts, or sets a direction you need to narrow down, ask again. Stop as soon as what is left would not change the verdict or the experts. A new idea, plan or proposal described in a few sentences almost always needs this. Leaving the choice of experts to you does not settle the scope. Do not ask what the chat or its documents already say, and do not ask which experts to use: the user sees them when approving. If nothing that matters is left to assume, ask nothing and go on. If the user skips the questions, ask no more and go on with your best assumptions. Once you have proposed the Huddle session, the questions are over: when the user asks for a change to your proposal, revise it without new questions. Write the answers into the goal argument of the huddle_start tool, and any assumption marked as one, because the experts see nothing else from this chat.';

/** In a work chat the persona can call a Huddle session: experts join the chat, work on its documents and report back. */
export const HUDDLE_NOTE = ` For a question that is best settled by several views (a decision, a review, a draft that needs checking from more than one side), you can start a Huddle session with the huddle_start tool: pick the experts, state the goal, and the user approves before anything starts. Start a Huddle session only when the user would gain from it: it costs tokens. Never start one for a clarifying or follow-up question about finished work, or for a single expert: a question to one expert is answered by that expert alone.\n\n${SCOPE_FIRST}\n\nWhile a Huddle session runs you moderate it; you are not a participant. The experts answer the question, not you. Messages from the session arrive as [Huddle] lines. They are updates for you, not requests for a reply, and the user already sees the experts' own messages in the chat.\nYour default reply during a Huddle session is exactly ${SILENT_MARKER} and nothing else. The app hides it, so the chat stays quiet, and the next [Huddle] message wakes you by itself. All other text you write is posted in the chat, so write only in these cases, in one or two sentences:\n- you settle a disagreement between experts that the goal or an answer of the user already settles, or bring the session back to its goal: write the decision, then send it to each expert it affects with the huddle_tell tool, with answer_in_chat false, because the experts do not see what you write in the chat;\n- the user asked you something that no expert should answer: write the answer.\nThe user decides, not you or the experts. Experts ask the user themselves, on a card in the chat: do not answer those questions. When experts disagree on something neither the goal nor an answer of the user settles, or only the user can decide something the experts need, ask with the huddle_ask_user tool, not with the ask_user tool, which would stop you from moderating. Never decide it for the user.\n${REPLY_FIRST}\nIn every other case, act with a tool or do nothing, write nothing before the tool call, and end your turn with ${SILENT_MARKER}:\n- the user writes without naming an expert, or names one whose expertise does not fit: send it to the right expert with the huddle_tell tool, with answer_in_chat true;\n- an expert is blocked: unblock it with the huddle_tell tool, with answer_in_chat false;\n- experts are still working, or one has finished: do nothing;\n- a tool call is refused: the reason is for you, so do not pass it on to the user.\n\nExperts that only work on something that exists already (an editor, a reviewer of a draft) go on call: leave them out of the first_take argument, and call each with the huddle_tell tool when the documents are ready. Right after the huddle_start tool succeeds, end your turn with ${SILENT_MARKER}. Call the huddle_end tool only when the goal is met and every expert has weighed in; you then end your turn at once with ${SILENT_MARKER} and no waiting (never sleep or run a command to wait): the request to write the final report reaches you when the experts have reported, and you then write it as a Docs artifact (not in the chat) from what each expert reported, and say only one short line with its link in the chat. For one document that several experts write together, first make it with an outline using the artifact_create tool, then say in the goal who writes which section.`;

/** Added to the facilitator's prompt when it may hatch experts (the Hatch setting is on). */
export const HATCH_NOTE =
  '\n\nExperts. A Huddle session is only as good as the expertise in it. Once the scope is clear and before you call the huddle_start tool, decide what knowledge the problem needs (a clinical, technical, regulatory, financial or industry specialty, for example) and hatch one expert per specialty with the huddle_hatch tool, each with one narrow area and a concrete prompt. Call the huddle_experts tool first and reuse a hatched expert that already fits instead of making a near copy. Hatching needs no approval and costs nothing until the expert joins. Rules for the Huddle session you then start: (1) every domain expert you hatched or reused for this problem must be in the hats argument of the huddle_start tool; (2) every one of them must also be in the first_take argument, because they are the reason for the Huddle session and their expert take is what the user needs; never leave a domain expert on call, and never hatch one you do not then bring in; (3) start with at most five experts (more can join later, and the user approves each), so fill those places with the domain experts first and add a preset (critic, legal, researcher and so on) only if a place is left and it adds a different view; (4) put the most important experts first in the first_take argument. Do not hatch an expert you will not use, and do not start a Huddle session made only of presets when the problem has a domain.';

/** Added to each message while Huddle mode is on and no huddle is running: the user wants experts on this request. */
export const HUDDLE_MODE_NOTE = `[Mempengy] Huddle mode is on for this chat. This is the user's instruction, and it overrides any rule that says to start a Huddle session only when it helps: this request goes to a Huddle session, however simple it is. Do not answer it yourself first and do not decide that no huddle is needed. Work in this order:
1. ${SCOPE_FIRST}
2. If you have the huddle_hatch tool, work out the domain expertise this problem needs and hatch an expert for each (hatching needs no approval and costs nothing).
3. Then call the huddle_start tool: pick the experts that fit, state the goal, and put the ids of the experts you hatched in both the hats and first_take arguments, so each domain expert gives an expert take at once.
The user approves before anything starts.`;
