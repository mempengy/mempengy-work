import { copy, theme } from '../../../../themes/active';
import { useEffect, useRef, useState } from 'preact/hooks';
import type { HuddleInfo, HuddleMemberInfo } from '../../../../shared/ipc';
import { api } from '../../api';
import { colorOf } from '../hat-colors';
import { notice, personaName } from '../../state';
import { ipcErrorMessage } from '@/lib/errors';
import { Button } from '../../components/ui/button';
import { MemberAvatar } from './MemberAvatar';
import { ModeratorAvatar, PERSONA_COLOR } from './huddle-messages';

const kTokens = (n: number) => `${Math.round(n / 1000)}k`;
/** 5137k reads badly: from a million up, say 5.1M. */
const mTokens = (n: number) => (n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)}M` : kTokens(n));

/** A number that eases to its new value, so a token count climbs instead of jumping. */
function useTween(target: number, ms = 600): number {
  const [v, setV] = useState(target);
  const from = useRef(target);
  useEffect(() => {
    const start = performance.now();
    const a = from.current;
    let raf = 0;
    const tick = (t: number) => {
      const k = Math.min(1, (t - start) / ms);
      const cur = a + (target - a) * (1 - Math.pow(1 - k, 3));
      from.current = cur;
      setV(cur);
      if (k < 1) {
        raf = requestAnimationFrame(tick);
      }
    };

    raf = requestAnimationFrame(tick);

    return () => cancelAnimationFrame(raf);
  }, [target, ms]);

  return v;
}

/** The members in the chat header, with the token budget and End. A banner under it says what state the huddle is in. */
export function HuddleRoster({
  threadId,
  info,
  onOpenMember,
  working = false
}: {
  threadId: string;
  info: HuddleInfo;
  onOpenMember?: (m: HuddleMemberInfo) => void;
  /** The chat (the moderator) is running now. */ working?: boolean;
}) {
  const [menu, setMenu] = useState<string | null>(null);
  const run = async (f: () => Promise<unknown>) => {
    try {
      await f();
    } catch (e) {
      notice.value = ipcErrorMessage(e);
    }
  };

  const members = info.members.filter((m) => m.status !== 'removed');
  const shown = useTween(info.usedTokens);
  const unlimited = info.budgetTokens === 0;
  const ratio = unlimited ? 0 : Math.min(1, info.usedTokens / Math.max(1, info.budgetTokens));
  const over = !unlimited && info.usedTokens > info.budgetTokens;
  // The shared activity line shows whoever changed what they are doing most recently, so the roster itself never changes size.
  const stamps = useRef(new Map<string, { text: string; at: number }>());
  const now = Date.now();
  for (const m of members) {
    const text = m.doing || '';
    const prev = stamps.current.get(m.threadId);
    if (!prev || prev.text !== text) {
      stamps.current.set(m.threadId, { text, at: now });
    }
  }

  const busy = members.filter((m) => m.status === 'running' || m.status === 'queued');
  const latest = [...busy].sort((a, b) => (stamps.current.get(b.threadId)?.at ?? 0) - (stamps.current.get(a.threadId)?.at ?? 0))[0];
  const activity = latest
    ? {
        who: latest.name,
        color: colorOf(latest.color),
        text: latest.doing || (latest.status === 'queued' ? copy.huddle.status.waitingTurnLower : 'thinking'),
        more: busy.length - 1
      }
    : working
      ? { who: personaName(), color: PERSONA_COLOR, text: 'thinking', more: 0 }
      : null;
  const dot = (m: HuddleMemberInfo): string => {
    if (m.status === 'done') {
      return theme.colors.status.done;
    }

    if (m.status === 'blocked') {
      return theme.colors.status.blocked;
    }

    if (m.status === 'queued' || /^waiting/.test(m.doing)) {
      return theme.colors.status.waiting;
    }

    if (m.status === 'running') {
      return colorOf(m.color);
    }

    return 'var(--muted-foreground)';
  };

  const statusOf = (m: HuddleMemberInfo) =>
    m.status === 'done' || m.status === 'blocked' ? (m.status === 'done' ? copy.common.done : copy.huddle.status.blocked) : m.doing || m.status;

  return (
    <div class="px-3 pb-1 pt-2.5">
      <div class="rounded-2xl border bg-card shadow-sm">
        <div class="flex items-center gap-4 px-4 pt-2.5">
          <div class="no-scrollbar -my-2 flex min-w-0 items-center gap-3 overflow-x-auto px-1.5 py-3">
            <span class="relative flex shrink-0" title={`${personaName()}: ${working ? copy.huddle.status.thinkingLower : copy.huddle.status.moderatingLower}`}>
              <ModeratorAvatar size={34} working={working} />
              <span class="pointer-events-none absolute -bottom-px -right-px size-2.5 rounded-full border-2 border-card bg-muted-foreground/50" />
            </span>
            {members.length > 0 && <span class="h-6 w-px shrink-0 bg-border" aria-hidden="true" />}
            {members.map((m) => {
              const color = colorOf(m.color);
              const finished = m.status === 'done' || m.status === 'blocked';

              return (
                <div key={m.threadId} class="relative shrink-0">
                  <button
                    type="button"
                    class={`relative flex rounded-full transition-opacity duration-200 ${finished ? 'opacity-55 hover:opacity-100' : ''}`}
                    title={copy.huddle.roster.memberMenu(m.name, statusOf(m))}
                    aria-label={copy.huddle.roster.memberOpen(m.name, statusOf(m))}
                    onClick={() => onOpenMember?.(m)}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      setMenu(menu === m.threadId ? null : m.threadId);
                    }}
                  >
                    <MemberAvatar initials={m.initials} color={color} size={34} working={m.status === 'running'} avatar={m.avatar} />
                    <span
                      class="pointer-events-none absolute -bottom-px -right-px size-2.5 rounded-full border-2 border-card transition-colors duration-300"
                      style={{ background: dot(m) }}
                    />
                  </button>
                  {menu === m.threadId && (
                    <div class="enter-soft absolute left-0 top-full z-20 mt-1.5 min-w-44 rounded-xl border bg-popover p-1 text-sm shadow-lg" role="menu">
                      <div class="px-2.5 pb-1 pt-1.5 text-xs" style={{ color }}>
                        {m.name} <span class="text-muted-foreground">· {statusOf(m)}</span>
                      </div>
                      {onOpenMember && (
                        <button
                          type="button"
                          role="menuitem"
                          class="block w-full rounded-lg px-2.5 py-1.5 text-left hover:bg-accent"
                          onClick={() => {
                            setMenu(null);

                            return onOpenMember(m);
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
                          setMenu(null);

                          return void run(() => api.huddle.remove(threadId, m.name));
                        }}
                      >
                        {copy.huddle.roster.remove}
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
          <div class="ml-auto flex shrink-0 items-center gap-4">
            <span class="flex flex-col items-end gap-1.5 text-[11px] text-muted-foreground" title={copy.huddle.roster.tokensTitle}>
              <span class="tabular-nums">
                <span class={over ? 'font-medium text-warning' : 'font-medium text-foreground'}>{mTokens(shown)}</span>
                {unlimited ? copy.huddle.roster.noLimit : ` / ${mTokens(info.budgetTokens)}`}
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
            {info.status !== 'ending' && (
              <button
                type="button"
                class="rounded-full px-2.5 py-1 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                onClick={() => void run(() => api.huddle.end(threadId))}
              >
                {copy.huddle.roster.end}
              </button>
            )}
          </div>
        </div>
        {info.status === 'running' ? (
          <div class="mt-2.5 flex h-9 items-center gap-2 rounded-b-2xl border-t bg-muted/30 px-4 text-xs" aria-live="polite">
            {activity ? (
              <span key={`${activity.who}:${activity.text}`} class="ticker-in flex min-w-0 items-center gap-1.5">
                <span class="size-1.5 shrink-0 animate-pulse rounded-full" style={{ background: activity.color }} />
                <span class="font-medium" style={{ color: activity.color }}>
                  {activity.who}
                </span>
                <span class="truncate text-muted-foreground">{activity.text}</span>
              </span>
            ) : (
              <span class="text-muted-foreground/70">{copy.huddle.roster.allIdle}</span>
            )}
            {activity && activity.more > 0 && <span class="ml-auto shrink-0 text-muted-foreground/70">{copy.huddle.roster.moreWorking(activity.more)}</span>}
          </div>
        ) : null}
        <HuddleBanner threadId={threadId} info={info} />
      </div>
    </div>
  );
}

/** One banner at a time: wrapping up, a budget that ran out, or a pause. */
export function HuddleBanner({ threadId, info }: { threadId: string; info: HuddleInfo }) {
  const run = async (f: () => Promise<unknown>) => {
    try {
      await f();
    } catch (e) {
      notice.value = ipcErrorMessage(e);
    }
  };

  if (info.status === 'ending') {
    const live = info.members.filter((m) => m.status !== 'removed');
    const done = live.filter((m) => m.status === 'done' || m.status === 'blocked').length;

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
            onClick={() => void run(() => api.huddle.forceStop(threadId))}
          >
            {copy.huddle.roster.forceStop}
          </Button>
        </span>
      </Banner>
    );
  }

  if (info.status === 'paused' && info.budgetReached) {
    return (
      <Banner>
        {copy.huddle.roster.budgetUsed(mTokens(info.budgetTokens))}
        <span class="ml-auto flex gap-2">
          <Button size="sm" variant="ghost" class="h-7 rounded-full border" onClick={() => void run(() => api.huddle.keepGoing(threadId))}>
            {copy.huddle.roster.keepGoing}
          </Button>
          <Button size="sm" variant="ghost" class="h-7 rounded-full border" onClick={() => void run(() => api.huddle.end(threadId))}>
            {copy.huddle.roster.summarize}
          </Button>
        </span>
      </Banner>
    );
  }

  if (info.status === 'paused') {
    return (
      <Banner>
        {copy.huddle.roster.paused}
        <span class="ml-auto flex gap-2">
          <Button size="sm" variant="ghost" class="h-7 rounded-full border" onClick={() => void run(() => api.huddle.resume(threadId))}>
            {copy.huddle.roster.resume}
          </Button>
          <Button size="sm" variant="ghost" class="h-7 rounded-full border" onClick={() => void run(() => api.huddle.end(threadId))}>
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
