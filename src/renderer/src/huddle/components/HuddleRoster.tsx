import { copy, theme } from '../../../../themes/active';
import { useEffect, useRef, useState } from 'preact/hooks';
import type { HuddleInfo, HuddleMemberInfo } from '../../../../shared/ipc';
import { api } from '../../api';
import { colorOf } from '../../actors/colors';
import { notice, personaName } from '../../state';
import { ipcErrorMessage } from '@/lib/errors';
import { Button } from '../../components/ui/button';
import { useEdgeFade } from '@/components/ui/use-edge-fade';
import { cn } from '@/lib/utils';
import { MemberAvatar } from '../../actors/MemberAvatar';
import { ProfilePopover, profileForName } from '../../actors/ProfilePopover';
import { PERSONA_COLOR } from '../../actors/looks';
import { ModeratorAvatar } from './huddle-messages';
import { formatUsedTokens } from '../token-labels';

/** A number that eases to its new value, so a token count climbs instead of jumping. */
function useTween(target: number, ms = 600): number {
  const [value, setValue] = useState(target);
  const from = useRef(target);
  useEffect(() => {
    const start = performance.now();
    const origin = from.current;
    let raf = 0;
    const tick = (now: number) => {
      const progress = Math.min(1, (now - start) / ms);
      const current = origin + (target - origin) * (1 - Math.pow(1 - progress, 3));
      from.current = current;
      setValue(current);
      if (progress < 1) {
        raf = requestAnimationFrame(tick);
      }
    };

    raf = requestAnimationFrame(tick);

    return () => cancelAnimationFrame(raf);
  }, [target, ms]);

  return value;
}

const runAction = async (action: () => Promise<unknown>) => {
  try {
    await action();
  } catch (e) {
    notice.value = ipcErrorMessage(e);
  }
};

/** The shared activity line shows whoever changed what they are doing most recently, so the roster itself never changes size. */
function useActivity(members: HuddleMemberInfo[], working: boolean) {
  const stamps = useRef(new Map<string, { text: string; at: number }>());
  const now = Date.now();
  for (const member of members) {
    const text = member.doing || '';
    const prev = stamps.current.get(member.threadId);
    if (!prev || prev.text !== text) {
      stamps.current.set(member.threadId, { text, at: now });
    }
  }

  const changedAt = (member: HuddleMemberInfo) => stamps.current.get(member.threadId)?.at ?? 0;
  const busy = members.filter((member) => member.status === 'running' || member.status === 'queued');
  const latest = [...busy].sort((left, right) => changedAt(right) - changedAt(left))[0];
  if (latest) {
    const waitingText = latest.status === 'queued' ? copy.huddle.status.waitingTurnLower : 'thinking';

    return { who: latest.name, color: colorOf(latest.color), text: latest.doing || waitingText, more: busy.length - 1 };
  }

  return working ? { who: personaName(), color: PERSONA_COLOR, text: 'thinking', more: 0 } : null;
}

function dotOf(member: HuddleMemberInfo): string {
  if (member.status === 'done') {
    return theme.colors.status.done;
  }

  if (member.status === 'blocked') {
    return theme.colors.status.blocked;
  }

  if (member.status === 'queued' || /^waiting/.test(member.doing)) {
    return theme.colors.status.waiting;
  }

  return member.status === 'running' ? colorOf(member.color) : 'var(--muted-foreground)';
}

function statusOf(member: HuddleMemberInfo): string {
  if (member.status === 'done') {
    return copy.common.done;
  }

  return member.status === 'blocked' ? copy.huddle.status.blocked : member.doing || member.status;
}

/** The members in the chat header, with the token budget and End. A banner under it says what state the huddle is in. */
export function HuddleRoster({
  threadId,
  info: huddleInfo,
  onOpenMember,
  working = false
}: {
  threadId: string;
  // oxlint-disable-next-line id-denylist -- prop name used by Chat.tsx
  info: HuddleInfo;
  onOpenMember?: (member: HuddleMemberInfo) => void;
  /** The chat (the moderator) is running now. */ working?: boolean;
}) {
  const [menu, setMenu] = useState<string | null>(null);
  const members = huddleInfo.members.filter((member) => member.status !== 'removed');
  const activity = useActivity(members, working);
  const avatarRow = useRef<HTMLDivElement>(null);
  const { hasMoreBefore, hasMoreAfter, measure } = useEdgeFade(avatarRow);

  return (
    <div class="relative px-3 pb-1 pt-2.5">
      {/* Fades out what scrolls past above the card. */}
      <div class="pointer-events-none absolute inset-x-0 top-0 h-6 bg-gradient-to-b from-background to-transparent" />
      <div class="relative rounded-2xl border bg-card shadow-sm">
        <div class="flex items-center gap-4 px-4 pt-2.5">
          <div
            ref={avatarRow}
            class={cn(
              'no-scrollbar edge-fade -my-2 flex min-w-0 items-center gap-3 overflow-x-auto px-1.5 py-3',
              hasMoreBefore && 'edge-fade-start',
              hasMoreAfter && 'edge-fade-end'
            )}
            onScroll={measure}
          >
            <span class="relative flex shrink-0" title={`${personaName()}: ${working ? copy.huddle.status.thinkingLower : copy.huddle.status.moderatingLower}`}>
              <ModeratorAvatar size={34} working={working} />
              <span class="pointer-events-none absolute -bottom-px -right-px size-2.5 rounded-full border-2 border-card bg-muted-foreground/50" />
            </span>
            {members.length > 0 && <span class="h-6 w-px shrink-0 bg-border" aria-hidden="true" />}
            {members.map((member) => (
              <RosterMember
                key={member.threadId}
                threadId={threadId}
                member={member}
                isMenuOpen={menu === member.threadId}
                onToggleMenu={() => setMenu(menu === member.threadId ? null : member.threadId)}
                onCloseMenu={() => setMenu(null)}
                onOpenMember={onOpenMember}
              />
            ))}
          </div>
          <div class="ml-auto flex shrink-0 items-center gap-4">
            <TokenBudget used={huddleInfo.usedTokens} budget={huddleInfo.budgetTokens} />
            {huddleInfo.status !== 'ending' && (
              <button
                type="button"
                class="rounded-full px-2.5 py-1 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                onClick={() => void runAction(() => api.huddle.end(threadId))}
              >
                {copy.huddle.roster.end}
              </button>
            )}
          </div>
        </div>
        {huddleInfo.status === 'running' ? <ActivityLine activity={activity} hasQuestions={!!huddleInfo.questions?.length} /> : null}
        <HuddleBanner threadId={threadId} info={huddleInfo} />
      </div>
    </div>
  );
}

function RosterMember({
  threadId,
  member,
  isMenuOpen,
  onToggleMenu,
  onCloseMenu,
  onOpenMember
}: {
  threadId: string;
  member: HuddleMemberInfo;
  isMenuOpen: boolean;
  onToggleMenu: () => void;
  onCloseMenu: () => void;
  onOpenMember?: (member: HuddleMemberInfo) => void;
}) {
  const color = colorOf(member.color);
  const finished = member.status === 'done' || member.status === 'blocked';

  return (
    <div class="relative shrink-0">
      <ProfilePopover
        profile={profileForName(member.name)}
        class={`relative flex rounded-full transition-opacity duration-200 ${finished ? 'opacity-55 hover:opacity-100' : ''}`}
        title={copy.huddle.roster.memberMenu(member.name, statusOf(member))}
        ariaLabel={copy.huddle.roster.memberOpen(member.name, statusOf(member))}
        onContextMenu={(e) => {
          e.preventDefault();
          onToggleMenu();
        }}
      >
        <MemberAvatar initials={member.initials} color={color} size={34} working={member.status === 'running'} avatar={member.avatar} />
        <span
          class="pointer-events-none absolute -bottom-px -right-px size-2.5 rounded-full border-2 border-card transition-colors duration-300"
          style={{ background: dotOf(member) }}
        />
      </ProfilePopover>
      {isMenuOpen && (
        <div class="enter-soft absolute left-0 top-full z-20 mt-1.5 min-w-44 rounded-xl border bg-popover p-1 text-sm shadow-lg" role="menu">
          <div class="px-2.5 pb-1 pt-1.5 text-xs" style={{ color }}>
            {member.name} <span class="text-muted-foreground">· {statusOf(member)}</span>
          </div>
          {onOpenMember && (
            <button
              type="button"
              role="menuitem"
              class="block w-full rounded-lg px-2.5 py-1.5 text-left hover:bg-accent"
              onClick={() => {
                onCloseMenu();

                return onOpenMember(member);
              }}
            >
              {copy.huddle.messages.viewLog}
            </button>
          )}
          <button
            type="button"
            role="menuitem"
            class="block w-full rounded-lg px-2.5 py-1.5 text-left text-muted-foreground hover:bg-accent hover:text-foreground"
            onClick={() => {
              onCloseMenu();

              return void runAction(() => api.huddle.remove(threadId, member.name));
            }}
          >
            {copy.huddle.roster.remove}
          </button>
        </div>
      )}
    </div>
  );
}

function TokenBudget({ used, budget }: { used: number; budget: number }) {
  const shown = useTween(used);
  const unlimited = budget === 0;
  const ratio = unlimited ? 0 : Math.min(1, used / Math.max(1, budget));
  const over = !unlimited && used > budget;

  return (
    <span class="flex flex-col items-end gap-1.5 text-[11px] text-muted-foreground" title={copy.huddle.roster.tokensTitle}>
      <span class="tabular-nums">
        <span class={over ? 'font-medium text-warning' : 'font-medium text-foreground'}>{formatUsedTokens(shown)}</span>
        {unlimited ? copy.huddle.roster.noLimit : ` / ${formatUsedTokens(budget)}`}
      </span>
      {!unlimited && (
        <span class="h-[3px] w-20 overflow-hidden rounded-full bg-foreground/10">
          <span
            class={`block h-full rounded-full transition-[width,background-color] duration-500 ${ratio > 0.85 ? 'bg-warning' : 'bg-foreground/70'}`}
            style={{ width: `${Math.round(ratio * 100)}%` }}
          />
        </span>
      )}
    </span>
  );
}

function ActivityLine({ activity, hasQuestions }: { activity: ReturnType<typeof useActivity>; hasQuestions: boolean }) {
  return (
    <div class="mt-2.5 flex h-9 items-center gap-2 rounded-b-2xl border-t bg-muted/30 px-4 text-xs" aria-live="polite">
      {activity ? (
        <span key={`${activity.who}:${activity.text}`} class="ticker-in flex min-w-0 items-center gap-1.5">
          <span class="size-1.5 shrink-0 animate-pulse rounded-full" style={{ background: activity.color }} />
          <ProfilePopover profile={profileForName(activity.who)} class="shrink-0 whitespace-nowrap font-medium">
            <span style={{ color: activity.color }}>{activity.who}</span>
          </ProfilePopover>
          <span class="truncate text-muted-foreground">{activity.text}</span>
        </span>
      ) : (
        <span class="text-muted-foreground/70">{hasQuestions ? copy.huddle.roster.waitingForYou : copy.huddle.roster.allIdle}</span>
      )}
      {activity && activity.more > 0 && <span class="ml-auto shrink-0 text-muted-foreground/70">{copy.huddle.roster.moreWorking(activity.more)}</span>}
    </div>
  );
}

/** One banner at a time: wrapping up, a budget that ran out, or a pause. */
// oxlint-disable-next-line id-denylist -- prop name in the exported signature
export function HuddleBanner({ threadId, info: huddleInfo }: { threadId: string; info: HuddleInfo }) {
  if (huddleInfo.status === 'ending') {
    const live = huddleInfo.members.filter((member) => member.status !== 'removed');
    const done = live.filter((member) => member.status === 'done' || member.status === 'blocked').length;

    return (
      <Banner>
        {copy.huddle.roster.wrapping}
        <span class="ml-auto flex items-center gap-2.5">
          <span class="h-[3px] w-16 overflow-hidden rounded-full bg-foreground/10" aria-hidden="true">
            <span
              class="block h-full rounded-full bg-foreground/70 transition-[width] duration-500"
              style={{ width: `${live.length ? Math.round((done / live.length) * 100) : 0}%` }}
            />
          </span>
          <span class="tabular-nums text-muted-foreground" aria-live="polite">
            {copy.huddle.roster.progress(done, live.length)}
          </span>
          <Button
            size="sm"
            variant="ghost"
            class="h-7 rounded-full border border-destructive/40 text-destructive hover:bg-destructive/10 hover:text-destructive"
            title={copy.huddle.roster.stopNow}
            onClick={() => void runAction(() => api.huddle.forceStop(threadId))}
          >
            {copy.huddle.roster.forceStop}
          </Button>
        </span>
      </Banner>
    );
  }

  // What to do about it is asked above the message box (see `BudgetCard`).
  if (huddleInfo.status === 'paused' && huddleInfo.budgetReached) {
    return <Banner>{copy.huddle.roster.budgetUsed}</Banner>;
  }

  if (huddleInfo.status === 'paused') {
    return (
      <Banner>
        {copy.huddle.roster.paused}
        <span class="ml-auto flex gap-2">
          <Button size="sm" variant="ghost" class="h-7 rounded-full border" onClick={() => void runAction(() => api.huddle.resume(threadId))}>
            {copy.huddle.roster.resume}
          </Button>
          <Button size="sm" variant="ghost" class="h-7 rounded-full border" onClick={() => void runAction(() => api.huddle.end(threadId))}>
            {copy.huddle.roster.endSummary}
          </Button>
        </span>
      </Banner>
    );
  }

  return null;
}

function Banner({ children }: { children: preact.ComponentChildren }) {
  return (
    <div class="banner-in">
      <div class="min-h-0 overflow-hidden">
        <div class="mt-2.5 flex min-h-9 items-center gap-2 rounded-b-2xl border-t bg-muted/30 px-4 py-1 text-xs text-foreground">{children}</div>
      </div>
    </div>
  );
}
