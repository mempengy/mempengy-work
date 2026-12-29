import type { Generated } from 'kysely';
import type { QuestionStatus } from './question-store';
import type { HuddleStatus, MemberStatus } from './store';

export interface HatsTable {
  id: string;
  name: string;
  initials: string;
  color: number;
  short: string;
  prompt: string;
  avatar: string | null;
  model: string | null;
  created_at: number;
}

export interface ChatHatsTable {
  id: string;
  thread_id: string;
  name: string;
  initials: string;
  color: number;
  short: string;
  prompt: string;
  avatar: string | null;
  created_at: number;
}

export interface HuddleTeamsTable {
  id: string;
  name: string;
  hat_ids: string;
  created_at: number;
}

export interface HuddlesTable {
  id: string;
  thread_id: string;
  status: HuddleStatus;
  goal: string;
  budget_tokens: number;
  started_at: number;
  ended_at: number | null;
  summary: string;
}

export interface HuddleMembersTable {
  thread_id: string;
  huddle_id: string;
  hat_id: string;
  name: string;
  status: MemberStatus;
  note: string;
  on_call: number;
  assumptions: string;
  created_at: number;
}

export interface HuddleMessagesTable {
  id: Generated<number>;
  huddle_id: string;
  from: string;
  to: string | null;
  root_id: number | null;
  artifact_id: number | null;
  comment_id: number | null;
  quote: string;
  body: string;
  depth: number;
  created_at: number;
}

export interface HuddleQuestionsTable {
  id: Generated<number>;
  huddle_id: string;
  asked_by: string;
  message_id: number;
  header: string;
  question: string;
  options: string;
  recommendation: string;
  why: string;
  status: QuestionStatus;
  answer: string;
  created_at: number;
}

export interface HuddleInboxTable {
  id: Generated<number>;
  recipient: string;
  message_id: number;
  delivered: number;
}

export interface HuddleFocusTable {
  thread_id: string;
  hat_id: string;
}

/** One block of message, question and inbox numbers: see `row-ids.ts`. */
export interface HuddleIdBlocksTable {
  id: Generated<number>;
  reserved_at: number;
}

export interface HuddleDatabase {
  hats: HatsTable;
  chat_hats: ChatHatsTable;
  huddle_teams: HuddleTeamsTable;
  huddles: HuddlesTable;
  huddle_members: HuddleMembersTable;
  huddle_messages: HuddleMessagesTable;
  huddle_questions: HuddleQuestionsTable;
  huddle_inbox: HuddleInboxTable;
  huddle_focus: HuddleFocusTable;
  huddle_id_blocks: HuddleIdBlocksTable;
}
