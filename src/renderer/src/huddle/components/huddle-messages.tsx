import type { Block } from '../../../../shared/transcript';
import type { HuddleQuote } from '../../../../shared/huddle/events';
import { addressedText } from '../../../../shared/huddle/lines';
import { stateOf } from '../../agent';
import { REVEAL_ROW } from '../../components/chat/reveal-row';
import type { HuddleInfo } from '../../../../shared/ipc';
import type { Actor } from '../../../../shared/actor';
import { memberIdOf } from '../../../../shared/actor';
import { hatList, huddle, loadHats, memberNames } from '../state';
import { knownExperts } from '../known-experts';
import { memberLook, PERSONA_COLOR, personaLook } from '../../actors/looks';
import type { HuddleStats } from '../rows';
import { colorOf } from '../../actors/colors';
import { personaName, activeId } from '../../state';
import { MemberAvatar } from '../../actors/MemberAvatar';
import { useState } from 'preact/hooks';
import { openTab } from '../../tabs';
import { setPane } from '../../layout';
import { useCanAnimate, useEnter } from '../../components/chat/enter';
import { Markdown, revealed } from '../../components/Markdown';
import { huddleHeading } from '../title';
import { copy } from '../../../../themes/active';

/** The colour of each expert's name, for the @mentions in a message. The same object until the experts change, so a message is not redrawn for nothing. */
let colorsFor: { sources: unknown[]; colors: Record<string, string> } | null = null;

function mentionColors(): Record<string, string> {
  const sources = [huddle.value?.members, memberNames.value, hatList.value];
  if (colorsFor && colorsFor.sources.every((source, i) => source === sources[i])) {
    return colorsFor.colors;
  }

  const colors = Object.fromEntries(knownExperts().map((expert) => [expert.name.toLowerCase(), expert.color]));
  colorsFor = { sources, colors };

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

/** A quiet line where an expert joined or left a huddle that had begun. */
export function HuddleRosterLine({ b }: { b: Extract<Block, { kind: 'huddle_roster' }> }) {
  const fade = useEnter(b.id, 'enter-soft');

  return <div class={`py-1 text-center text-[13px] text-muted-foreground ${fade}`}>{copy.huddle.messages[b.change](b.name)}</div>;
}

/** Brings the quoted message into view. A long transcript draws only the rows near the view, so it is asked to draw that one. */
function revealMessage(from: HTMLElement, messageId: number) {
  const target = document.querySelector(`[data-huddle-message="${messageId}"]`);
  if (target) {
    target.scrollIntoView({ block: 'center', behavior: 'smooth' });

    return;
  }

  const blocks = stateOf(activeId.value).blocks;
  const block = blocks.find((other) => other.kind === 'huddle_post' && other.messageId === messageId);
  if (block) {
    from.dispatchEvent(new CustomEvent(REVEAL_ROW, { bubbles: true, detail: block.id }));
  }
}

/** The message a reply answers, above the reply: who wrote it and its first line, in their colour. */
function Quote({ quote }: { quote: HuddleQuote }) {
  const color = mentionColors()[quote.name.toLowerCase()];

  return (
    <button
      type="button"
      class="my-1 block w-full border-l-[3px] bg-muted/60 px-2.5 py-1 text-left"
      style={{ borderColor: color }}
      title={copy.huddle.messages.jumpToQuoted}
      onClick={(e) => revealMessage(e.currentTarget, quote.messageId)}
    >
      <span class="block text-xs font-medium" style={{ color }}>
        {quote.name}
      </span>
      <span class="block truncate text-[13px] text-muted-foreground">{quote.text}</span>
    </button>
  );
}

/** A message on the huddle floor or in a member's thread: the member's avatar and name, then its words in a bubble. A run of messages from one member shares the avatar and name. */
export function HuddleMessage({ b, continued = false }: { b: Extract<Block, { kind: 'huddle_post' }>; continued?: boolean }) {
  loadHats(); // the names it may mention include experts who are not in this huddle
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
    <div class={`${ROW} ${continued ? '-mt-1' : ''} ${enter}`} data-huddle-message={b.messageId}>
      {continued ? <span class="w-8 shrink-0" /> : <TraceAvatar actor={b.from} look={look} />}
      <div class="min-w-0 flex-1">
        {!continued && (
          <div class="mb-0.5 flex items-center gap-1.5 text-sm font-medium" style={{ color: look.color }}>
            {b.name || look.name}
            <ExpertTag />
          </div>
        )}
        {b.quote && <Quote quote={b.quote} />}
        <div class={`${BODY} ${text}`}>
          <Markdown text={addressedText(b)} startAt={startAt} mentions={mentionColors()} />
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
