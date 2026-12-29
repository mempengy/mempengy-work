// What the huddle keeps and the changes it makes to it. The working half holds all of it in memory and writes each change through one
// of these, in order; what has to happen together is one operation.
import { read, write, type OperationTable } from '@mempengy/feature-api/main';
import { z } from 'zod';
import type {
  ChatHatsTable,
  Exported,
  HatsTable,
  HuddleInboxTable,
  HuddleMembersTable,
  HuddleMessagesTable,
  HuddleQuestionsTable,
  HuddlesTable,
  HuddleTeamsTable,
  QuestionStatus
} from './rows';

/** A huddle with all that hangs on it, as a copy of it is made. */
export interface HuddleCopy {
  huddle: HuddlesTable;
  members: HuddleMembersTable[];
  messages: HuddleMessagesTable[];
  questions: HuddleQuestionsTable[];
  inbox: HuddleInboxTable[];
}

export interface HuddleData {
  rows: {
    /** Every row, in the order it was made. */
    load(): Promise<Exported>;
    /**
     * The huddles of the chats an import brought in, with what they hold, and the experts and teams. Messages, questions and inbox
     * entries take new numbers. Where the app's own documents and comments went is already written into the rows.
     */
    import(exported: unknown, importedChatIds: string[]): Promise<void>;
    /** Removes what a chat leaves behind. */
    dropChat(threadId: string): Promise<void>;
    /** Removes what belongs to chats that are not there. */
    sweep(liveChatIds: string[]): Promise<void>;
  };
  ids: {
    /** The number of a new block of message, question and inbox numbers that are nobody else's. */
    reserveBlock(): Promise<number>;
  };
  huddles: {
    add(huddle: HuddlesTable): Promise<void>;
    change(id: string, change: Partial<HuddlesTable>): Promise<void>;
    copy(copy: HuddleCopy): Promise<void>;
  };
  members: {
    add(member: HuddleMembersTable): Promise<void>;
    change(threadId: string, change: Partial<HuddleMembersTable>): Promise<void>;
  };
  messages: {
    add(message: HuddleMessagesTable): Promise<void>;
  };
  inbox: {
    add(entry: HuddleInboxTable): Promise<void>;
    markDelivered(ids: number[]): Promise<void>;
  };
  focus: {
    /** Who the user is talking to in a chat: an expert, or nobody. */
    set(threadId: string, hatId: string | null): Promise<void>;
  };
  questions: {
    add(question: HuddleQuestionsTable): Promise<void>;
    /** Gives these questions a status, and an answer when there is one. */
    settle(ids: number[], status: QuestionStatus, answer?: string): Promise<void>;
  };
  hats: {
    add(hat: HatsTable): Promise<void>;
    change(hat: HatsTable): Promise<void>;
    remove(id: string): Promise<void>;
  };
  chatHats: {
    add(hats: ChatHatsTable[]): Promise<void>;
    /** Drops a hatched expert, moving the members of these huddles that wear it to `savedId`. */
    replace(id: string, savedId: string, huddleIds: string[]): Promise<void>;
  };
  teams: {
    add(team: HuddleTeamsTable): Promise<void>;
    change(id: string, name: string, hatIds: string): Promise<void>;
    remove(id: string): Promise<void>;
  };
}

const id = z.string().max(1000);
const ids = z.array(id).max(1_000_000);
const rowNumber = z.number().int();
const rowNumbers = z.array(rowNumber).max(1_000_000);
const text = z.string().max(10_000_000);
const optionalText = text.nullable();
const huddleStatus = z.enum(['running', 'paused', 'ending', 'ended']);
const memberStatus = z.enum(['idle', 'running', 'queued', 'done', 'blocked', 'removed']);
const questionStatus = z.enum(['open', 'answered', 'skipped', 'unanswered', 'withdrawn']);

const hatFields = { id, name: text, initials: text, color: rowNumber, short: text, prompt: text, avatar: optionalText, created_at: rowNumber };
const hat = z.strictObject({ ...hatFields, model: optionalText });
const chatHat = z.strictObject({ ...hatFields, thread_id: id });
const team = z.strictObject({ id, name: text, hat_ids: text, created_at: rowNumber });
const huddleFields = {
  id,
  thread_id: id,
  status: huddleStatus,
  goal: text,
  budget_tokens: rowNumber,
  started_at: rowNumber,
  ended_at: rowNumber.nullable(),
  summary: text
};
const huddle = z.strictObject(huddleFields);
const memberFields = {
  thread_id: id,
  huddle_id: id,
  hat_id: id,
  name: text,
  status: memberStatus,
  note: text,
  on_call: rowNumber,
  assumptions: text,
  created_at: rowNumber
};
const member = z.strictObject(memberFields);
const message = z.strictObject({
  id: rowNumber,
  huddle_id: id,
  from: text,
  to: optionalText,
  root_id: rowNumber.nullable(),
  artifact_id: rowNumber.nullable(),
  comment_id: rowNumber.nullable(),
  quote: text,
  body: text,
  depth: rowNumber,
  created_at: rowNumber
});
const question = z.strictObject({
  id: rowNumber,
  huddle_id: id,
  asked_by: text,
  message_id: rowNumber,
  header: text,
  question: text,
  options: text,
  recommendation: text,
  why: text,
  status: questionStatus,
  answer: text,
  created_at: rowNumber
});
const entry = z.strictObject({ id: rowNumber, recipient: id, message_id: rowNumber, delivered: rowNumber });
const copied = z.strictObject({
  huddle,
  members: z.array(member).max(100_000),
  messages: z.array(message).max(1_000_000),
  questions: z.array(question).max(100_000),
  inbox: z.array(entry).max(1_000_000)
});

/** For what carries a whole huddle, or every one of them. */
const WHOLE = 500_000_000;
const LARGE = 50_000_000;

export const huddleOperations: OperationTable<HuddleData> = {
  'rows.load': read(z.tuple([])),
  'rows.import': write(z.tuple([z.unknown(), ids]), WHOLE),
  'rows.dropChat': write(z.tuple([id])),
  'rows.sweep': write(z.tuple([ids]), LARGE),
  'ids.reserveBlock': write(z.tuple([])),
  'huddles.add': write(z.tuple([huddle]), LARGE),
  'huddles.change': write(z.tuple([id, z.strictObject(huddleFields).partial()]), LARGE),
  'huddles.copy': write(z.tuple([copied]), WHOLE),
  'members.add': write(z.tuple([member]), LARGE),
  'members.change': write(z.tuple([id, z.strictObject(memberFields).partial()]), LARGE),
  'messages.add': write(z.tuple([message]), LARGE),
  'inbox.add': write(z.tuple([entry])),
  'inbox.markDelivered': write(z.tuple([rowNumbers]), LARGE),
  'focus.set': write(z.tuple([id, id.nullable()])),
  'questions.add': write(z.tuple([question]), LARGE),
  'questions.settle': write(z.tuple([rowNumbers, questionStatus, text.optional()]), LARGE),
  'hats.add': write(z.tuple([hat]), LARGE),
  'hats.change': write(z.tuple([hat]), LARGE),
  'hats.remove': write(z.tuple([id])),
  'chatHats.add': write(z.tuple([z.array(chatHat).max(100_000)]), LARGE),
  'chatHats.replace': write(z.tuple([id, id, ids]), LARGE),
  'teams.add': write(z.tuple([team]), LARGE),
  'teams.change': write(z.tuple([id, text, text]), LARGE),
  'teams.remove': write(z.tuple([id]))
};
