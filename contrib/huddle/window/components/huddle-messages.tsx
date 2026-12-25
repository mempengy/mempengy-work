import { huddleBlockOf, type HuddleBlock } from '../../common/blocks';
import type { HuddleQuote } from '../../common/events';
import { addressedText } from '../../common/lines';
import { stateOf } from '../../../../src/renderer/src/agent';
import { QuoteButton, ReplyQuote, revealInTranscript } from '../../../../src/renderer/src/components/chat/ReplyQuote';
import type { ReplyQuoteInfo } from '../../../../src/renderer/src/chat-slots';
import type { HuddleInfo } from '../../common/types';
import type { Actor } from '../../../../src/shared/actor';
import { hatList, huddleOf, loadHats, memberNamesOf } from '../state';
import { knownNames } from '../known-experts';
import { agentLook, PERSONA_COLOR, personaLook } from '../../../../src/renderer/src/actors/looks';
import { ProfilePopover, profileForActor, profileForName } from '../../../../src/renderer/src/actors/ProfilePopover';
import type { HuddleStats } from '../rows';
import { colorOf } from '../../../../src/renderer/src/actors/colors';
import { personaName, activeId } from '../../../../src/renderer/src/state';
import { MemberAvatar } from '../../../../src/renderer/src/actors/MemberAvatar';
import type { Ref } from 'preact';
import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import { ChevronDown } from 'lucide-preact';
import { cn } from '@/lib/utils';
import { openTab } from '../../../../src/renderer/src/tabs';
import { setPane } from '../../../../src/renderer/src/layout';
import { useCanAnimate, useEnter } from '../../../../src/renderer/src/components/chat/enter';
import { Markdown, revealed } from '../../../../src/renderer/src/components/Markdown';
import { huddleHeading } from '../title';
import { copy } from '../../../../src/themes/active';
import { usePaneThreadId } from '@/pane-context';
import { EXPERT_TAB, FACILITATOR_TAB } from '../tab-kinds';

/** The colour of each name, for the @mentions in a message. The same object until the names change, so a message is not redrawn for nothing. */
const colorsByChat = new Map<string | null, { sources: unknown[]; colors: Record<string, string> }>();

function mentionColors(threadId: string | null): Record<string, string> {
  const sources = [personaName(), huddleOf(threadId)?.members, memberNamesOf(threadId), hatList.value];
  const cached = colorsByChat.get(threadId);
  if (cached && cached.sources.every((source, i) => source === sources[i])) {
    return cached.colors;
  }

  const colors = Object.fromEntries(knownNames(threadId).map((expert) => [expert.name.toLowerCase(), expert.color]));
  colorsByChat.set(threadId, { sources, colors });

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

  openTab(id, { kind: EXPERT_TAB, id: memberThreadId, title: copy.huddle.workLogOf(name) });
  setPane(id, true);
}

/** The avatar of a member, which opens its profile popover. */
function TraceAvatar({ actor, look, working }: { actor: Actor; look: ReturnType<typeof agentLook>; working?: boolean }) {
  const profile = profileForActor(actor);

  return (
    <ProfilePopover profile={profile} class="shrink-0 self-start rounded-full" ariaLabel={look.name}>
      <MemberAvatar initials={look.initials} color={look.color} size={32} avatar={look.avatar} working={working} />
    </ProfilePopover>
  );
}

/** A quiet line where an expert joined or left a huddle that had begun. */
export function HuddleRosterLine({ b }: { b: Extract<HuddleBlock, { kind: 'huddle_roster' }> }) {
  const fade = useEnter(b.id, 'enter-soft');
  const text = copy.huddle.messages[b.change](b.name);
  const index = text.indexOf(b.name);
  const profile = profileForName(b.name);

  if (index < 0 || !profile) {
    return <div class={`py-1 text-center text-[13px] text-muted-foreground ${fade}`}>{text}</div>;
  }

  return (
    <div class={`py-1 text-center text-[13px] text-muted-foreground ${fade}`}>
      {text.slice(0, index)}
      <ProfilePopover profile={profile} class="font-medium text-foreground">
        {b.name}
      </ProfilePopover>
      {text.slice(index + b.name.length)}
    </div>
  );
}

/** The message a reply answers, above the reply, in its writer's colour. */
function Quote({ quote }: { quote: HuddleQuote }) {
  const threadId = usePaneThreadId();
  const jump = (from: HTMLElement) => {
    const block = stateOf(threadId).blocks.find((other) => {
      const own = huddleBlockOf(other);

      return own?.kind === 'huddle_post' && own.messageId === quote.messageId;
    });
    revealInTranscript(from, `[data-huddle-message="${quote.messageId}"]`, block?.id);
  };

  return <QuoteButton name={quote.name} text={quote.text} color={mentionColors(threadId)[quote.name.toLowerCase()]} onClick={jump} />;
}

/** A message on the huddle floor or in a member's thread: the member's avatar and name, then its words in a bubble. A run of messages from one member shares the avatar and name. */
export function HuddleMessage({
  b,
  continued = false,
  replyQuote
}: {
  b: Extract<HuddleBlock, { kind: 'huddle_post' }>;
  continued?: boolean;
  replyQuote?: ReplyQuoteInfo;
}) {
  const threadId = usePaneThreadId();
  loadHats(); // the names it may mention include experts who are not in this huddle
  const isFacilitator = b.from === 'persona';
  const look = isFacilitator ? personaLook() : agentLook(b.from);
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
            <ProfilePopover profile={profileForActor(b.from)}>{b.name || look.name}</ProfilePopover>
            {!isFacilitator && <ExpertTag />}
          </div>
        )}
        {b.quote && <Quote quote={b.quote} />}
        {replyQuote && <ReplyQuote quote={replyQuote} />}
        <div class={`${BODY} ${text}`}>
          <Markdown text={addressedText(b)} startAt={startAt} mentions={mentionColors(threadId)} />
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

  openTab(id, { kind: FACILITATOR_TAB });
  setPane(id, true);
}

/** The moderator's avatar, like a member's: it opens its profile popover, and a ring turns while the chat is working. */
export function ModeratorAvatar({ size = 32, working = false }: { size?: number; working?: boolean }) {
  const name = personaName();

  return (
    <ProfilePopover profile={profileForActor('persona')} class="flex shrink-0 self-start rounded-full" ariaLabel={name}>
      <MemberAvatar {...personaLook()} size={size} working={working} />
    </ProfilePopover>
  );
}

/** Row look for the moderator's messages, shared with the experts'. */
export const MODERATOR_ROW = `${ROW}`;
export const MESSAGE_BODY = BODY;

/** The moderator's name with its tag, above its words. */
export function ModeratorName() {
  const name = personaName();

  return (
    <div class="mb-0.5 flex items-center gap-1.5 text-sm font-medium" style={{ color: PERSONA_COLOR }}>
      <ProfilePopover profile={profileForActor('persona')}>{name}</ProfilePopover>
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

type Marker = Extract<HuddleBlock, { kind: 'huddle_marker' }>;
type LiveHuddle = HuddleInfo | null;

/** A thin line that draws itself toward the words between two of them. */
const Rule = ({ side, draw }: { side: string; draw: string }) => <span class={`h-px flex-1 ${side} bg-border ${draw}`} />;

/** Where a huddle began: a card with the goal, who is in it and the budget. Where it ended: a quiet line with what it came to and a way to the moderator's trace. */
export function HuddleMarker({ b, stats }: { b: Marker; stats?: HuddleStats }) {
  const current = huddleOf(usePaneThreadId());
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

/** Huddles whose card is open, so that it stays open when the chat drops its row and draws it again. */
const openedHuddleIds = new Set<number>();

function useKeptOpen(blockId: number) {
  const [isOpen, setOpen] = useState(() => openedHuddleIds.has(blockId));
  const toggle = () => {
    if (isOpen) {
      openedHuddleIds.delete(blockId);
    } else {
      openedHuddleIds.add(blockId);
    }

    setOpen(!isOpen);
  };

  return [isOpen, toggle] as const;
}

/** Whether the closed card cuts off any of its words: the goal at two lines, or the names at one. */
function useIsCutOff(isOpen: boolean, goal: string, names: string) {
  const goalRef = useRef<HTMLParagraphElement>(null);
  const namesRef = useRef<HTMLSpanElement>(null);
  const [isCutOff, setCutOff] = useState(false);

  // Measured again when the width changes what fits. An open card cuts off nothing, so it keeps the last answer.
  useLayoutEffect(() => {
    if (isOpen) {
      return;
    }

    const elements = [goalRef.current, namesRef.current].filter((element) => element !== null);
    const measure = () => setCutOff(elements.some((element) => element.scrollHeight > element.clientHeight + 1 || element.scrollWidth > element.clientWidth));
    const observer = new ResizeObserver(measure);
    elements.forEach((element) => observer.observe(element));
    measure();

    return () => observer.disconnect();
  }, [isOpen, goal, names]);

  return { goalRef, namesRef, isCutOff };
}

function StartedMarker({ b, live, draw, fade }: { b: Marker; live: LiveHuddle; draw: string; fade: string }) {
  const goal = b.goal || live?.goal || '';
  const { title, long } = huddleHeading(goal, b.title);
  const running = !!live && live.status !== 'ended';
  const at = b.ts ? new Date(b.ts).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : '';
  const [isOpen, toggle] = useKeptOpen(b.id);
  const names = live ? live.members.map((member) => member.name).join(', ') : '';
  const { goalRef, namesRef, isCutOff } = useIsCutOff(isOpen, goal, names);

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
            <p
              ref={goalRef}
              class={cn('mt-1.5 select-text text-[13px] leading-relaxed text-muted-foreground', isOpen ? 'whitespace-pre-wrap' : 'line-clamp-2')}
            >
              {goal}
            </p>
          )}
          {(isCutOff || isOpen) && <BriefToggle isOpen={isOpen} onClick={toggle} />}
        </div>
        {live && <MarkerRoster live={live} names={names} namesRef={namesRef} isOpen={isOpen} />}
      </div>
    </div>
  );
}

function BriefToggle({ isOpen, onClick }: { isOpen: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      class="mt-2 inline-flex items-center gap-1 text-[13px] text-muted-foreground hover:text-foreground"
      aria-expanded={isOpen}
      onClick={onClick}
    >
      <ChevronDown class={cn('size-3.5 transition-transform', isOpen && 'rotate-180')} />
      {isOpen ? copy.chat.huddle.hideBrief : copy.chat.huddle.showBrief}
    </button>
  );
}

/** Who is in the running huddle, and its token budget. */
function MarkerRoster({ live, names, namesRef, isOpen }: { live: HuddleInfo; names: string; namesRef: Ref<HTMLSpanElement>; isOpen: boolean }) {
  const members = live.members;
  const budget = live.budgetTokens;

  return (
    <div class="flex items-center gap-3 border-t px-5 py-3 text-[13px] text-muted-foreground">
      <span class="flex shrink-0">
        <span class="rounded-full ring-2 ring-card">
          <ProfilePopover profile={profileForActor('persona')} class="flex rounded-full">
            <MemberAvatar {...personaLook()} size={24} />
          </ProfilePopover>
        </span>
        {members.map((member) => (
          <span key={member.threadId} class="-ml-1.5 rounded-full ring-2 ring-card">
            <ProfilePopover profile={profileForName(member.name)} class="flex rounded-full">
              <MemberAvatar initials={member.initials} color={colorOf(member.color)} size={24} avatar={member.avatar} />
            </ProfilePopover>
          </span>
        ))}
      </span>
      <span ref={namesRef} class={cn('min-w-0 flex-1', !isOpen && 'truncate')}>
        {members.length > 0
          ? members.map((member, i) => (
              <span key={member.threadId}>
                {i > 0 && ', '}
                <ProfilePopover profile={profileForName(member.name)} class="hover:text-foreground">
                  {member.name}
                </ProfilePopover>
              </span>
            ))
          : names}
      </span>
      {budget > 0 && (
        <span class="shrink-0">
          {copy.huddle.messages.budget(budget >= 1_000_000 ? `${+(budget / 1_000_000).toFixed(1)}M` : `${Math.round(budget / 1000)}k`)}
        </span>
      )}
    </div>
  );
}
