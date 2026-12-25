import { copy, theme } from '../../../src/themes/active';
import type { HuddleMemberInfo } from '../common/types';
import { initialsOf, personaLook } from '../../../src/renderer/src/actors/looks';
import { colorOf } from '../../../src/renderer/src/actors/colors';
import type { Look, Profile } from '../../../src/renderer/src/chat-slots';
import { statusOf } from '../../../src/renderer/src/agent';
import { activeId, personaName } from '../../../src/renderer/src/state';
import { openTab } from '../../../src/renderer/src/tabs';
import { setPane } from '../../../src/renderer/src/layout';
import { hatList, hatsByThread, huddle, huddlesByThread, loadHats, memberNames, memberNamesByThread, memberNamesOf, huddleOf } from './state';
import { EXPERT_TAB, FACILITATOR_TAB } from './tab-kinds';
import { huddleCopy } from '../copy';

export function findMemberById(memberId: string): HuddleMemberInfo | undefined {
  const activeMember = huddle.value?.members.find((candidate) => candidate.threadId === memberId);
  if (activeMember) {
    return activeMember;
  }

  for (const cached of Object.values(huddlesByThread.value)) {
    const member = cached?.members.find((candidate) => candidate.threadId === memberId);
    if (member) {
      return member;
    }
  }

  return undefined;
}

export function findMemberName(memberId: string): string | undefined {
  if (memberNames.value[memberId]) {
    return memberNames.value[memberId];
  }

  for (const names of Object.values(memberNamesByThread.value)) {
    if (names[memberId]) {
      return names[memberId];
    }
  }

  return undefined;
}

function findHatByName(name: string) {
  const lowered = name.toLowerCase();
  const activeHat = hatList.value.find((candidate) => candidate.name.toLowerCase() === lowered);
  if (activeHat) {
    return activeHat;
  }

  for (const hats of Object.values(hatsByThread.value)) {
    const hat = hats.find((candidate) => candidate.name.toLowerCase() === lowered);
    if (hat) {
      return hat;
    }
  }

  return undefined;
}

const openWorkLogTab = (memberThreadId: string, name: string) => {
  const id = activeId.value;
  if (!id) {
    return;
  }

  openTab(id, { kind: EXPERT_TAB, id: memberThreadId, title: huddleCopy.workLogOf(name) });
  setPane(id, true);
};

const openModeratorTab = () => {
  const id = activeId.value;
  if (!id) {
    return;
  }

  openTab(id, { kind: FACILITATOR_TAB });
  setPane(id, true);
};

export const moderatorDot = (isWorking: boolean): string => (isWorking ? personaLook().color : 'var(--muted-foreground)');

export const memberDot = (member: HuddleMemberInfo): string => {
  if (member.status === 'done') {
    return theme.colors.status.done;
  }

  if (member.status === 'blocked') {
    return theme.colors.status.blocked;
  }

  if (member.status === 'queued' || /^waiting/i.test(member.doing)) {
    return theme.colors.status.waiting;
  }

  return member.status === 'running' ? colorOf(member.color) : 'var(--muted-foreground)';
};

const capitalize = (text: string): string => (text ? text.charAt(0).toUpperCase() + text.slice(1) : text);

export const memberStatus = (member: HuddleMemberInfo): string => {
  if (member.status === 'done') {
    return copy.common.done;
  }

  if (member.status === 'blocked') {
    return huddleCopy.status.blocked;
  }

  if (member.doing) {
    return capitalize(member.doing);
  }

  if (member.status === 'queued') {
    return huddleCopy.status.waitingTurn;
  }

  if (member.status === 'running') {
    return copy.common.working;
  }

  return huddleCopy.status.idle;
};

/** How a member is shown: as the huddle says while it is in it, and after that as its expert, found by name. */
export function lookOf(memberId: string): Look {
  const member = findMemberById(memberId);
  const name = findMemberName(memberId) ?? member?.name ?? huddleCopy.member;
  loadHats();
  const shown = member ?? findHatByName(name);

  return shown
    ? { name, initials: shown.initials, color: colorOf(shown.color), avatar: shown.avatar }
    : { name, initials: initialsOf(name), color: colorOf(2) };
}

/** The same for a member known only by name, as one who has been asked and has not answered is. */
export function lookNamed(name: string, threadId: string | null = activeId.value): Look {
  const shown = findHatByName(name) ?? huddleOf(threadId)?.members.find((candidate) => candidate.name === name);

  return shown
    ? { name, initials: shown.initials, color: colorOf(shown.color), avatar: shown.avatar }
    : { name, initials: initialsOf(name), color: colorOf(2) };
}

const roleOf = (isHatched: boolean | undefined) => (isHatched ? huddleCopy.profile.hatchedRole : huddleCopy.expert);

const liveMemberProfile = (member: HuddleMemberInfo): Profile => {
  const hat = hatList.value.find((candidate) => candidate.id === member.hatId);

  return {
    name: member.name,
    initials: member.initials,
    color: colorOf(member.color),
    avatar: member.avatar,
    role: roleOf(hat?.hatched),
    status: memberStatus(member),
    statusDot: memberDot(member),
    bio: hat?.short,
    action: { label: huddleCopy.profile.openLog, run: () => openWorkLogTab(member.threadId, member.name) }
  };
};

/** Profile card data for a member thread id (live or from an earlier huddle). */
export function profileOf(memberId: string): Profile {
  loadHats();
  const member = findMemberById(memberId);
  if (member && member.status !== 'removed') {
    return liveMemberProfile(member);
  }

  const name = findMemberName(memberId) ?? huddleCopy.member;
  const hat = findHatByName(name);

  return {
    name,
    initials: hat?.initials ?? initialsOf(name),
    color: colorOf(hat?.color ?? 2),
    avatar: hat?.avatar,
    role: roleOf(hat?.hatched),
    status: huddleCopy.profile.earlierStatus,
    statusDot: theme.colors.status.done,
    bio: hat?.short,
    action: { label: huddleCopy.profile.openLog, run: () => openWorkLogTab(memberId, name) }
  };
}

/** Profile card data for a display name (moderator, live member, earlier member, or known preset). */
export function profileNamed(rawName: string, threadId: string | null = activeId.value): Profile | undefined {
  const lowered = rawName.toLowerCase();
  const currentPersona = personaName();
  if (lowered === currentPersona.toLowerCase()) {
    const look = personaLook();
    const isWorking = threadId ? statusOf(threadId) === 'running' : false;
    const hasBusyExperts = (huddleOf(threadId)?.members ?? []).some((member) => member.status === 'running' || member.status === 'queued');
    let status = huddleCopy.status.idle;
    if (isWorking) {
      status = hasBusyExperts ? huddleCopy.status.waitingExperts : huddleCopy.status.thinking;
    } else if (isHuddleLive(threadId)) {
      status = huddleCopy.status.moderating;
    }

    return {
      name: currentPersona,
      initials: look.initials,
      color: look.color,
      avatar: look.avatar,
      role: huddleCopy.moderator,
      status,
      statusDot: moderatorDot(isWorking),
      bio: huddleCopy.profile.moderatorBio,
      action: { label: huddleCopy.profile.openLog, run: openModeratorTab }
    };
  }

  const liveMember = huddleOf(threadId)?.members.find((candidate) => candidate.status !== 'removed' && candidate.name.toLowerCase() === lowered);
  if (liveMember) {
    return profileOf(liveMember.threadId);
  }

  const earlierEntry = Object.entries(memberNamesOf(threadId)).find(([, name]) => name.toLowerCase() === lowered);
  if (earlierEntry) {
    return profileOf(earlierEntry[0]);
  }

  loadHats();
  const hat = hatList.value.find((candidate) => candidate.name.toLowerCase() === lowered);
  if (hat) {
    return {
      name: hat.name,
      initials: hat.initials,
      color: colorOf(hat.color),
      avatar: hat.avatar,
      role: hat.hatched ? huddleCopy.profile.hatchedRole : huddleCopy.expert,
      status: huddleCopy.profile.notInChat,
      bio: hat.short
    };
  }

  return undefined;
}

export function isHuddleLive(threadId: string | null = activeId.value): boolean {
  const current = huddleOf(threadId);

  return !!current && current.status !== 'ended';
}
