// The huddle's rows as plain values: what the operations take and give, and what the working half holds in memory.
export type QuestionStatus = 'open' | 'answered' | 'skipped' | 'unanswered' | 'withdrawn';
export type HuddleStatus = 'running' | 'paused' | 'ending' | 'ended';
export type MemberStatus = 'idle' | 'running' | 'queued' | 'done' | 'blocked' | 'removed';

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
  id: number;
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
  id: number;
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
  id: number;
  recipient: string;
  message_id: number;
  delivered: number;
}

export interface HuddleFocusTable {
  thread_id: string;
  hat_id: string;
}

/** Every row the huddle keeps, by the name it has in an export. */
export interface Exported {
  hats: HatsTable[];
  teams: HuddleTeamsTable[];
  chatHats: ChatHatsTable[];
  huddles: HuddlesTable[];
  members: HuddleMembersTable[];
  messages: HuddleMessagesTable[];
  questions: HuddleQuestionsTable[];
  inbox: HuddleInboxTable[];
  focus: HuddleFocusTable[];
}
