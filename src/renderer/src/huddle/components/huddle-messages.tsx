import type { Block } from '../../../../shared/transcript';
import type { HuddleInfo, HuddleMemberInfo } from '../../../../shared/ipc';
import type { Hat } from '../../../../shared/huddle/hats';
import type { Actor } from '../../../../shared/actor';
import { memberIdOf } from '../../../../shared/actor';
import { hatList, huddle, loadHats, memberNames } from '../state';
import { colorOf } from '../hat-colors';
import { personaName, activeId } from '../../state';
import { MemberAvatar } from './MemberAvatar';
import { useState } from 'preact/hooks';
import { openTab } from '../../tabs';
import { setPane } from '../../layout';
import { useCanAnimate, useEnter } from '../../components/chat/enter';
import { Markdown, revealed } from '../../components/Markdown';
import { huddleHeading } from '../title';
import { copy } from '../../../../themes/active';

/** A member's penguin, small, for a label in the editor or in a claim. Empty for the user and the assistant. */
export function ActorMark({ actor, size = 14 }: { actor: Actor; size?: number }) {
  if (!memberIdOf(actor)) {
    return null;
  }

  const look = memberLook(actor);

  return <MemberAvatar initials={look.initials} color={look.color} size={size} avatar={look.avatar} />;
}

/** The initials for a name: its first letter and the first letter of the next word, or the first two letters. */
export const initialsOf = (name: string): string => {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length >= 2) {
    return (words[0][0] + words[1][0]).toUpperCase();
  }

  return name.slice(0, 2).toUpperCase();
};

/** The persona's look is a member's look: a penguin in its own colour and a headset, in every place a member shows. */
export const PERSONA_COLOR = colorOf(1);
export const personaLook = (): { initials: string; color: string; name: string; avatar: { headwear: string; outfit: string } } => {
  const name = personaName();

  return { initials: initialsOf(name), color: PERSONA_COLOR, name, avatar: { headwear: 'headset', outfit: 'none' } };
};

type Look = { initials: string; color: string; name: string; avatar?: { headwear: string; outfit: string } };

function lookFrom(name: string, member: HuddleMemberInfo | undefined, hat: Hat | undefined): Look {
  return {
    initials: member?.initials ?? hat?.initials ?? initialsOf(name),
    color: member ? colorOf(member.color) : colorOf(hat?.color ?? 2),
    name,
    avatar: member?.avatar ?? hat?.avatar ?? undefined
  };
}

/** The member's avatar colour, from the huddle when the member is in it. */
export const memberLook = (actor: Actor): Look => {
  const id = memberIdOf(actor);
  const member = id ? huddle.value?.members.find((item) => item.threadId === id) : undefined;
  const name = id ? (memberNames.value[id] ?? member?.name ?? copy.huddle.member) : copy.huddle.member;
  // After the huddle the member is no longer in it: its look comes from its expert, found by name.
  loadHats();
  const hat = member ? undefined : hatList.value.find((candidate) => candidate.name === name);

  return lookFrom(name, member, hat);
};

/** The colour of each member's name, for the @mentions in a message. The same object until the roster changes, so a message is not redrawn for nothing. */
let colorsFor: { members: unknown; colors: Record<string, string> } | null = null;

function mentionColors(): Record<string, string> {
  const members = huddle.value?.members;
  if (colorsFor && colorsFor.members === members) {
    return colorsFor.colors;
  }

  const colors: Record<string, string> = {};
  for (const member of members ?? []) {
    colors[member.name.toLowerCase()] = colorOf(member.color);
  }

  colorsFor = { members, colors };

  return colors;
}

/** Messages in the band are flat rows, not bubbles: the avatar, a name line in the speaker's colour, then plain text. Colour stays in the avatar and the name. */
const ROW = '-mx-2 flex gap-3 rounded-xl px-2 py-1.5 transition-colors duration-150 hover:bg-muted/50';
const BODY = 'text-[15px] leading-relaxed text-foreground';
const Tag = ({ children }: { children: string }) => <span class="rounded-full border px-1.5 text-[11px] font-normal text-muted-foreground">{children}</span>;
const ExpertTag = () => <Tag>{copy.huddle.expert}</Tag>;

/** Opens a member's own thread beside the chat: its thinking, tool calls and edits, read as a trace. */
export function openTrace(memberThreadId: string, name: string) {
  const id = activeId.value;
  if (!id) {
    return;
  }

  openTab(id, { kind: 'expertLog', id: memberThreadId, title: copy.huddle.workLogOf(name) });
  setPane(id, true);
}

/** The avatar of a member, which opens its trace. */
function TraceAvatar({ actor, look, working }: { actor: Actor; look: ReturnType<typeof memberLook>; working?: boolean }) {
  const memberId = memberIdOf(actor);

  return (
    <button
      type="button"
      class="shrink-0 self-start rounded-full"
      title={copy.huddle.openWorkLogNamed(look.name)}
      aria-label={copy.huddle.openWorkLog(look.name)}
      disabled={!memberId}
      onClick={() => memberId && openTrace(memberId, look.name)}
    >
      <MemberAvatar initials={look.initials} color={look.color} size={32} avatar={look.avatar} working={working} />
    </button>
  );
}

/** A line the huddle sent to the facilitator that the floor does not already show (a wrap-up, a full thread): a quiet note, not the user's bubble. */
export function HuddleNote({ text }: { text: string }) {
  return <div class="px-1 text-xs text-muted-foreground">{copy.huddle.messages.tag(text)}</div>;
}

/** A message on the huddle floor or in a member's thread: the member's avatar and name, then its words in a bubble. A run of messages from one member shares the avatar and name. */
export function HuddleMessage({ b, continued = false }: { b: Extract<Block, { kind: 'huddle_post' }>; continued?: boolean }) {
  const look = memberLook(b.from);
  const enter = useEnter(b.id);
  const live = useCanAnimate(b.id);
  const text = useEnter(b.id, 'enter-soft');
  // A message that arrives live carries on from where its typing ghost got to. With no ghost it was never streamed, so it is shown whole, like one from the history.
  const [startAt] = useState(() => {
    const at = live ? revealed.get(b.from) : undefined;
    revealed.delete(b.from);

    return at;
  });

  return (
    <div class={`${ROW} ${continued ? '-mt-1' : ''} ${enter}`}>
      {continued ? <span class="w-8 shrink-0" /> : <TraceAvatar actor={b.from} look={look} />}
      <div class="min-w-0 flex-1">
        {!continued && (
          <div class="mb-0.5 flex items-center gap-1.5 text-sm font-medium" style={{ color: look.color }}>
            {b.name || look.name}
            <ExpertTag />
          </div>
        )}
        <div class={`${BODY} ${text}`}>
          <Markdown text={b.text} startAt={startAt} mentions={mentionColors()} />
        </div>
      </div>
    </div>
  );
}

/** Opens the moderator's trace beside the chat: what it thought and which tools it used during the huddle. */
export function openModerator() {
  const id = activeId.value;
  if (!id) {
    return;
  }

  openTab(id, { kind: 'facilitatorLog' });
  setPane(id, true);
}

/** The moderator's avatar, like a member's: it opens its trace, and a ring turns while the chat is working. */
export function ModeratorAvatar({ size = 32, working = false }: { size?: number; working?: boolean }) {
  const name = personaName();

  return (
    <button
      type="button"
      class="flex shrink-0 self-start rounded-full"
      title={copy.huddle.openWorkLogNamed(name)}
      aria-label={copy.huddle.openWorkLog(name)}
      onClick={openModerator}
    >
      <MemberAvatar {...personaLook()} size={size} working={working} />
    </button>
  );
}

/** Row look for the moderator's messages, shared with the experts'. */
export const MODERATOR_ROW = `${ROW}`;
export const MESSAGE_BODY = BODY;

/** The moderator's name with its tag, above its words. */
export function ModeratorName() {
  return (
    <div class="mb-0.5 flex items-center gap-1.5 text-sm font-medium" style={{ color: PERSONA_COLOR }}>
      {personaName()}
      <Tag>{copy.huddle.moderator}</Tag>
    </div>
  );
}

export interface HuddleStats {
  posts: number;
  experts: number;
  ms?: number;
}

const duration = (ms: number): string => {
  const minutes = Math.round(ms / 60000);
  if (minutes < 1) {
    return copy.huddle.messages.underMinute;
  }

  if (minutes < 60) {
    return copy.huddle.messages.minutes(minutes);
  }

  return copy.huddle.messages.hours(Math.floor(minutes / 60), minutes % 60);
};

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;

type Marker = Extract<Block, { kind: 'huddle_marker' }>;
type LiveHuddle = HuddleInfo | null;

/** A thin line that draws itself toward the words between two of them. */
const Rule = ({ side, draw }: { side: string; draw: string }) => <span class={`h-px flex-1 ${side} bg-border ${draw}`} />;

/** Where a huddle began: a card with the goal, who is in it and the budget. Where it ended: a quiet line with what it came to and a way to the moderator's trace. */
export function HuddleMarker({ b, stats }: { b: Marker; stats?: HuddleStats }) {
  const current = huddle.value;
  const live = current && current.id === b.huddleId ? current : null;
  const draw = useEnter(b.id, 'draw-line');
  const fade = useEnter(b.id, 'enter-soft');
  if (b.at === 'end') {
    return <EndedMarker stats={stats} draw={draw} fade={fade} />;
  }

  return <StartedMarker b={b} live={live} draw={draw} fade={fade} />;
}

function EndedMarker({ stats, draw, fade }: { stats?: HuddleStats; draw: string; fade: string }) {
  const parts = [plural(stats?.experts ?? 0, 'expert'), plural(stats?.posts ?? 0, 'post'), stats?.ms ? duration(stats.ms) : ''].filter(Boolean);

  return (
    <div class={`py-1 ${fade}`}>
      <div class="flex items-center gap-3 text-[13px] text-muted-foreground">
        <Rule side="origin-right" draw={draw} />
        <span>{copy.huddle.messages.ended(parts.join(' · '))}</span>
        <Rule side="origin-left" draw={draw} />
      </div>
      <div class="mt-1 text-center text-[13px]">
        <button type="button" class="text-primary underline decoration-border underline-offset-4 hover:decoration-current" onClick={openModerator}>
          {copy.huddle.messages.viewLog}
        </button>
      </div>
    </div>
  );
}

function StartedMarker({ b, live, draw, fade }: { b: Marker; live: LiveHuddle; draw: string; fade: string }) {
  const goal = b.goal || live?.goal || '';
  const { title, long } = huddleHeading(goal, b.title);
  const running = !!live && live.status !== 'ended';
  const at = b.ts ? new Date(b.ts).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : '';

  return (
    <div class={`space-y-3 py-1 ${fade}`}>
      <div class="flex items-center gap-3 text-[13px] text-muted-foreground">
        <Rule side="origin-right" draw={draw} />
        <span class="flex items-center gap-1.5">
          <span class={`size-1.5 rounded-full ${running ? 'bg-presence' : 'bg-muted-foreground/40'}`} />
          {copy.huddle.messages.started(at && ` · ${at}`)}
        </span>
        <Rule side="origin-left" draw={draw} />
      </div>
      <div class="overflow-hidden rounded-2xl border bg-card">
        <div class="px-5 py-4">
          {title && (
            <div role="heading" aria-level={3} class="font-serif text-[19px] font-normal leading-snug tracking-normal">
              {title}
            </div>
          )}
          {long && (
            <p class="mt-1.5 line-clamp-2 text-[13px] leading-relaxed text-muted-foreground" title={goal}>
              {goal}
            </p>
          )}
        </div>
        {live && <MarkerRoster live={live} />}
      </div>
    </div>
  );
}

/** Who is in the running huddle, and its token budget. */
function MarkerRoster({ live }: { live: HuddleInfo }) {
  const members = live.members;
  const budget = live.budgetTokens;

  return (
    <div class="flex items-center gap-3 border-t px-5 py-3 text-[13px] text-muted-foreground">
      <span class="flex shrink-0">
        <span class="rounded-full ring-2 ring-card">
          <MemberAvatar {...personaLook()} size={24} />
        </span>
        {members.map((member) => (
          <span key={member.threadId} class="-ml-1.5 rounded-full ring-2 ring-card">
            <MemberAvatar initials={member.initials} color={colorOf(member.color)} size={24} avatar={member.avatar} />
          </span>
        ))}
      </span>
      <span class="min-w-0 flex-1 truncate">{members.map((member) => member.name).join(', ')}</span>
      {budget > 0 && (
        <span class="shrink-0">
          {copy.huddle.messages.budget(budget >= 1_000_000 ? `${+(budget / 1_000_000).toFixed(1)}M` : `${Math.round(budget / 1000)}k`)}
        </span>
      )}
    </div>
  );
}
