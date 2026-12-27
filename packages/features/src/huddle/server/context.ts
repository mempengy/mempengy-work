import { huddleEventOf } from '@mempengy/shared/features/huddle/common/events';
import { type Actor, agentActor, type ThreadItem } from '@mempengy/shared/feature-api/shared';
import { isHuddleLine } from '@mempengy/shared/features/huddle/common/lines';
import { mentionedMembers } from '@mempengy/shared/features/huddle/common/mentions';

/** Default bounds on how much missed chat is included as catch-up context. */
export const MAX_CATCHUP_TURNS = 10;
export const MAX_CATCHUP_CHARS = 4_000;

export interface CatchUpNames {
  user: string;
  persona: string;
}

export interface CatchUpLimits {
  maxTurns?: number;
  maxChars?: number;
}

export interface ExpertCatchUpTarget {
  memberThreadId: string;
  memberName: string;
  /** Set when catching up a member during a running huddle, so we stop at that huddle's start and respect blindRound. */
  activeHuddleId?: string;
  blindRound?: boolean;
}

type Turn =
  | { kind: 'user'; text: string; quiet: boolean; replyTo?: string }
  | { kind: 'post'; from: Actor; name: string; text: string }
  | { kind: 'persona'; text: string }
  | { kind: 'marker'; at: 'start' | 'end'; huddleId: string };

/** Reduces a chat's saved transcript to the visible conversation turns and huddle boundaries, in order. */
function extractTurns(items: readonly ThreadItem[]): Turn[] {
  const turns: Turn[] = [];
  for (const item of items) {
    if (item.kind === 'user') {
      const text = item.text.trim();
      // What the huddle tells the facilitator is saved as a user message, but the user did not write it and the chat does not show it.
      if (text && !isHuddleLine(text)) {
        turns.push({ kind: 'user', text, quiet: !!item.quiet, replyTo: item.replyTo });
      }

      continue;
    }

    const event = huddleEventOf(item.event) ?? item.event;
    if (event.type === 'huddle_post') {
      const text = event.text.trim();
      if (text) {
        turns.push({ kind: 'post', from: event.from, name: event.name, text });
      }
    } else if (event.type === 'huddle_marker') {
      turns.push({ kind: 'marker', at: event.at, huddleId: event.huddleId });
    } else if (event.type === 'token' && event.ns.length === 0) {
      const text = event.text.trim();
      if (!text) {
        continue;
      }

      const prev = turns.at(-1);
      if (prev?.kind === 'persona') {
        prev.text = `${prev.text}\n${text}`;
      } else {
        turns.push({ kind: 'persona', text });
      }
    }
  }

  return turns;
}

/** Whether a user turn was already directed to this expert (via focus reply or @mention). */
function isAddressedTo(turn: Extract<Turn, { kind: 'user' }>, memberName: string): boolean {
  if (turn.replyTo?.toLowerCase() === memberName.toLowerCase()) {
    return true;
  }

  return turn.quiet && mentionedMembers(turn.text, [{ name: memberName }]).length > 0;
}

function formatLine(turn: Exclude<Turn, { kind: 'marker' }>, names: CatchUpNames): string {
  if (turn.kind === 'user') {
    const target = turn.replyTo ? ` (to ${turn.replyTo})` : '';

    return `- ${names.user}${target}: ${turn.text}`;
  }

  if (turn.kind === 'post') {
    return `- ${turn.name}: ${turn.text}`;
  }

  return `- ${names.persona}: ${turn.text}`;
}

/** Formats turns chronologically while keeping the newest turns within the turn and character caps. */
function formatTurns(turns: Exclude<Turn, { kind: 'marker' }>[], names: CatchUpNames, limits?: CatchUpLimits): string {
  const maxTurns = limits?.maxTurns ?? MAX_CATCHUP_TURNS;
  const maxChars = limits?.maxChars ?? MAX_CATCHUP_CHARS;
  const recent = turns.slice(-maxTurns);
  const kept: string[] = [];
  let total = 0;

  for (let i = recent.length - 1; i >= 0; i--) {
    let line = formatLine(recent[i], names);
    const separator = kept.length ? 1 : 0;
    if (total + separator + line.length > maxChars) {
      if (!kept.length && maxChars > 1) {
        // Keep at least the newest turn, trimmed to fit.
        line = `${line.slice(0, maxChars - 1).trimEnd()}…`;
        kept.push(line);
      }

      break;
    }

    kept.push(line);
    total += separator + line.length;
  }

  return kept.reverse().join('\n');
}

/** Whether this expert has already posted in the given huddle (used to preserve blindRound). */
function hasPostedInHuddle(turns: readonly Turn[], huddleId: string, actor: Actor): boolean {
  let startIdx = -1;
  for (let i = turns.length - 1; i >= 0; i--) {
    const turn = turns[i];
    if (turn.kind === 'marker' && turn.at === 'start' && turn.huddleId === huddleId) {
      startIdx = i;
      break;
    }
  }

  return turns.slice(startIdx + 1).some((turn) => turn.kind === 'post' && turn.from === actor);
}

/** Whether scanning backward for an expert should stop at this turn. */
function isExpertBoundary(turn: Turn, target: ExpertCatchUpTarget, actor: Actor): boolean {
  if (turn.kind === 'marker') {
    return target.activeHuddleId ? turn.at === 'start' && turn.huddleId === target.activeHuddleId : turn.at === 'end';
  }

  if (turn.kind === 'post') {
    return turn.from === actor;
  }

  return turn.kind === 'user' && isAddressedTo(turn, target.memberName);
}

/**
 * Visible chat turns an expert missed since it last participated in the room.
 * Empty when nothing else happened since its last turn, or while it has not yet given its blind first take.
 */
export function recentChatForExpert(items: readonly ThreadItem[], target: ExpertCatchUpTarget, names: CatchUpNames, limits?: CatchUpLimits): string {
  const turns = extractTurns(items);
  const actor = agentActor(target.memberThreadId);
  if (target.activeHuddleId && target.blindRound && !hasPostedInHuddle(turns, target.activeHuddleId, actor)) {
    return '';
  }

  const missed: Exclude<Turn, { kind: 'marker' }>[] = [];
  for (let i = turns.length - 1; i >= 0; i--) {
    const turn = turns[i];
    if (isExpertBoundary(turn, target, actor)) {
      break;
    }

    if (turn.kind !== 'marker') {
      missed.push(turn);
    }
  }

  return missed.length ? formatTurns(missed.reverse(), names, limits) : '';
}

/**
 * Expert follow-up turns the facilitator missed since its last turn (after a huddle ended).
 * Called during `notes`, after the incoming user message has already been appended to the transcript.
 */
export function recentChatForFacilitator(items: readonly ThreadItem[], names: CatchUpNames, limits?: CatchUpLimits): string {
  const turns = extractTurns(items);
  const last = turns.at(-1);
  // RunCoordinator records the incoming user message before asking hooks for notes; skip it here.
  const end = last?.kind === 'user' && !last.quiet ? turns.length - 2 : turns.length - 1;

  const missed: Exclude<Turn, { kind: 'marker' }>[] = [];
  for (let i = end; i >= 0; i--) {
    const turn = turns[i];
    if (turn.kind === 'marker' || turn.kind === 'persona') {
      break;
    }

    if (turn.kind === 'user' && !turn.quiet) {
      break;
    }

    missed.push(turn);
  }

  if (!missed.length) {
    return '';
  }

  return formatTurns(missed.reverse(), names, limits);
}
