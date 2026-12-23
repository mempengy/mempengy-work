import { copy } from '../../../themes/active';
import { initialsOf } from '../actors/looks';
import { colorOf } from '../actors/colors';
import type { Look } from '../chat-slots';
import { hatList, huddle, loadHats, memberNames } from './state';

/** How a member is shown: as the huddle says while it is in it, and after that as its expert, found by name. */
export function lookOf(memberId: string): Look {
  const member = huddle.value?.members.find((candidate) => candidate.threadId === memberId);
  const name = memberNames.value[memberId] ?? member?.name ?? copy.huddle.member;
  loadHats();
  const shown = member ?? hatList.value.find((candidate) => candidate.name === name);

  return shown
    ? { name, initials: shown.initials, color: colorOf(shown.color), avatar: shown.avatar }
    : { name, initials: initialsOf(name), color: colorOf(2) };
}

/** The same for a member known only by name, as one who has been asked and has not answered is. */
export function lookNamed(name: string): Look {
  const shown = hatList.value.find((candidate) => candidate.name === name) ?? huddle.value?.members.find((candidate) => candidate.name === name);

  return shown
    ? { name, initials: shown.initials, color: colorOf(shown.color), avatar: shown.avatar }
    : { name, initials: initialsOf(name), color: colorOf(2) };
}

export const isHuddleLive = (): boolean => !!huddle.value && huddle.value.status !== 'ended';
