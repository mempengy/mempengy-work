import type { Actor } from '../actor';
import type { AvatarLook } from '../../themes/avatar-ids';

/** A saved set of experts. */
export interface HuddleTeam {
  id: string;
  name: string;
  hatIds: string[];
}
/** One member of a huddle, as the window shows it. `doing` is a short text: editing "Pricing", waiting on Critic, thinking, or ''. */
export interface HuddleMemberInfo {
  threadId: string;
  hatId: string;
  name: string;
  initials: string;
  color: number;
  /** The penguin's dress, when the expert has one. */ avatar?: AvatarLook;
  status: 'idle' | 'running' | 'queued' | 'done' | 'blocked' | 'removed';
  note: string;
  doing: string;
}
/** A question that waits for the user during a huddle. */
export interface HuddleQuestion {
  id: number;
  askedBy: Actor;
  name: string;
  header: string;
  question: string;
  /** Empty for a question the user answers in their own words. */
  options: { label: string; description?: string }[];
  recommendation: string;
  /** What depends on the answer. */
  why: string;
}
/** What the user said to one of those questions. */
export interface HuddleAnswer {
  id: number;
  selected: string[];
  text?: string;
  /** The user leaves it to whoever asked. */
  isSkipped?: boolean;
}
/** A huddle in a chat, as the window shows it. */
export interface HuddleInfo {
  id: string;
  status: 'running' | 'paused' | 'ending' | 'ended';
  goal: string;
  budgetTokens: number;
  usedTokens: number;
  budgetReached: boolean;
  members: HuddleMemberInfo[];
  /** What the user has been asked and has not answered, oldest first. */ questions: HuddleQuestion[];
  /** The live claims on this chat's artifacts: who is working on which part. */ claims: {
    artifactId: number;
    part: string;
    /** Which section so headed, counting from 0, when the part is a section. */
    nth?: number;
    /** The document block the lock is on, when it is on one. */
    blockId?: number;
    actor: Actor;
    expiresAt: number;
  }[];
}
