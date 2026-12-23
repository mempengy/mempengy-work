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
/** A huddle in a chat, as the window shows it. */
export interface HuddleInfo {
  id: string;
  status: 'running' | 'paused' | 'ending' | 'ended';
  goal: string;
  budgetTokens: number;
  usedTokens: number;
  budgetReached: boolean;
  members: HuddleMemberInfo[];
  /** The live claims on this chat's artifacts: who is working on which part. */ claims: {
    artifactId: number;
    part: string;
    actor: Actor;
    expiresAt: number;
  }[];
}
