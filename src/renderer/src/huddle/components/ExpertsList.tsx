import { copy, theme } from '../../../../themes/active';
import { ChevronRight, Users } from 'lucide-preact';
import { useEffect, useState } from 'preact/hooks';
import type { Hat } from '../../../../shared/huddle/hats';
import { PRESET_HATS } from '../../../../shared/huddle/hats';
import type { HuddleMemberInfo } from '../../../../shared/ipc';
import { memberActor } from '../../../../shared/actor';
import { api } from '../../api';
import { colorOf } from '../../actors/colors';
import { useDocs } from '@/docs';
import { huddleOf, memberNamesOf } from '../state';
import { notice, personaName } from '../../state';
import { ipcErrorMessage } from '@/lib/errors';
import { loadHuddle } from '../api';
import { statusOf } from '../../agent';
import { MemberAvatar } from '../../actors/MemberAvatar';
import { PERSONA_COLOR, initialsOf, personaLook } from '../../actors/looks';
import { openModerator, openTrace } from './huddle-messages';
import { usePaneThreadId } from '@/pane-context';

const { done: GREEN, waiting: AMBER, blocked: RED } = theme.colors.status;

/** A status such as `reading "Pricing brief"` with the document title picked out. */
function Status({ text }: { text: string }) {
  const match = /^(\w+(?: \w+)?) "(.+)"$/.exec(text);
  const cap = (word: string) => word.charAt(0).toUpperCase() + word.slice(1);
  if (!match) {
    return <>{cap(text)}</>;
  }

  return (
    <>
      {cap(match[1])} <i class="not-italic text-primary">{match[2]}</i>
    </>
  );
}

/** Everyone who has been in this conversation's huddles, grouped: the moderator, the experts in the running huddle, and earlier ones. Opening one shows its work log. */
export function ExpertsList() {
  const id = usePaneThreadId();
  const snapshot = huddleOf(id);
  const memberNames = memberNamesOf(id);
  const [hats, setHats] = useState<Hat[]>(PRESET_HATS);
  useEffect(() => {
    void api.hats.list(id ?? undefined).then(
      (listed) => setHats(Array.isArray(listed) && listed.length ? listed : PRESET_HATS),
      () => setHats(PRESET_HATS)
    );
    // Signal reads, listed so the hats reload when the roster changes.
    // oxlint-disable-next-line react/exhaustive-deps
  }, [id, snapshot?.members.length, Object.keys(memberNames).length]);
  const makePermanent = (hatId: string, hatName: string) => {
    if (!id) {
      return;
    }

    api.hats.promote(id, hatId).then(
      () => {
        notice.value = copy.huddle.experts.added(hatName);
        void api.hats.list(id).then(setHats);
        void loadHuddle(id);
      },
      (e) => (notice.value = ipcErrorMessage(e))
    );
  };

  const live = snapshot && snapshot.status !== 'ended' ? snapshot.members.filter((member) => member.status !== 'removed') : [];
  const liveIds = new Set(live.map((member) => member.threadId));
  const earlierIds = Object.keys(memberNames).filter((tid) => !liveIds.has(tid));
  const working = id ? statusOf(id) === 'running' : false;
  const name = personaName();
  const busy = live.filter((member) => member.status === 'running' || member.status === 'queued');
  const empty = live.length === 0 && earlierIds.length === 0;
  const sub = [live.length ? copy.huddle.experts.inHuddle(live.length) : '', earlierIds.length ? copy.huddle.experts.fromEarlier(earlierIds.length) : '']
    .filter(Boolean)
    .join(' · ');

  return (
    <div class="flex h-full flex-col">
      <div class="px-4 pb-2 pt-3.5">
        <div class="text-[15px] font-medium">{copy.huddle.experts.title}</div>
        <div class="mt-0.5 text-xs text-muted-foreground">{sub || copy.huddle.experts.detail}</div>
      </div>
      <div class="scroll-y flex-1 pb-3">
        {empty ? (
          <div class="grid h-full place-items-center px-6 text-center">
            <div>
              <Users size={20} class="mx-auto mb-2 text-muted-foreground" />
              <div class="text-sm font-medium">{copy.huddle.experts.none}</div>
              <div class="mt-1 max-w-56 text-xs text-muted-foreground">{copy.huddle.experts.noneDetail}</div>
            </div>
          </div>
        ) : (
          <>
            <Section label={copy.huddle.moderator} />
            <Row
              onOpen={openModerator}
              color={PERSONA_COLOR}
              name={name}
              role="Runs Huddle"
              dot="var(--muted-foreground)"
              line={moderatorLine(working, busy.length > 0)}
              avatar={<MemberAvatar {...personaLook()} size={36} working={working} />}
            />
            {live.length > 0 && <Section label={copy.huddle.experts.now} />}
            {live.map((member, i) => (
              <LiveRow key={member.threadId} member={member} first={i === 0} hats={hats} onKeep={makePermanent} />
            ))}
            {earlierIds.length > 0 && <Section label={copy.huddle.experts.earlier} />}
            {earlierIds.map((tid, i) => (
              <EarlierRow key={tid} threadId={tid} first={i === 0} hats={hats} onKeep={makePermanent} />
            ))}
          </>
        )}
      </div>
    </div>
  );
}

function moderatorLine(working: boolean, hasBusyExperts: boolean): string {
  if (!working) {
    return copy.huddle.status.idle;
  }

  return hasBusyExperts ? copy.huddle.status.waitingExperts : copy.huddle.status.thinking;
}

function dotColor(member: HuddleMemberInfo, color: string): string {
  if (member.status === 'done') {
    return GREEN;
  }

  if (member.status === 'blocked') {
    return RED;
  }

  if (member.status === 'queued' || /^waiting/.test(member.doing)) {
    return AMBER;
  }

  return member.status === 'running' ? color : 'var(--muted-foreground)';
}

function statusText(member: HuddleMemberInfo): string {
  if (member.status === 'done') {
    return copy.common.done;
  }

  if (member.status === 'blocked') {
    return copy.huddle.status.blocked;
  }

  if (member.doing) {
    return member.doing;
  }

  if (member.status === 'idle') {
    return copy.huddle.status.idle;
  }

  return member.status === 'queued' ? copy.huddle.status.waitingTurn : copy.huddle.status.thinking;
}

interface ExpertRowProps {
  first: boolean;
  hats: Hat[];
  onKeep: (hatId: string, hatName: string) => void;
}

/** An expert in the running huddle. */
function LiveRow({ member, first, hats, onKeep }: ExpertRowProps & { member: HuddleMemberInfo }) {
  const color = colorOf(member.color);
  const hatched = hats.some((hat) => hat.id === member.hatId && hat.hatched);

  return (
    <Row
      first={first}
      onOpen={() => openTrace(member.threadId, member.name)}
      color={color}
      name={member.name}
      role={hatched ? 'Hatched expert' : 'Expert'}
      dot={dotColor(member, color)}
      line={<Status text={statusText(member)} />}
      avatar={<MemberAvatar initials={member.initials} color={color} size={36} avatar={member.avatar} />}
      action={hatched ? { label: copy.huddle.experts.keep, run: () => onKeep(member.hatId, member.name) } : undefined}
    />
  );
}

/** An expert from an earlier huddle, known by the name of its thread. */
function EarlierRow({ threadId, first, hats, onKeep }: ExpertRowProps & { threadId: string }) {
  const name = memberNamesOf(usePaneThreadId())[threadId] ?? copy.huddle.expert;
  const hat = hats.find((match) => match.name === name);
  const color = colorOf(hat?.color ?? 2);
  const edits = useDocs().filter((doc) => doc.actor === memberActor(threadId)).length;

  return (
    <Row
      first={first}
      dim
      onOpen={() => openTrace(threadId, name)}
      color={color}
      name={name}
      role={hat?.hatched ? 'Hatched expert' : 'Expert'}
      action={hat?.hatched ? { label: copy.huddle.experts.keep, run: () => onKeep(hat.id, name) } : undefined}
      dot={GREEN}
      line={edits ? copy.huddle.experts.doneEdited(edits) : copy.common.done}
      avatar={<MemberAvatar initials={hat?.initials ?? initialsOf(name)} color={color} size={36} avatar={hat?.avatar} />}
    />
  );
}

function Section({ label }: { label: string }) {
  return <div class="px-4 pb-1 pt-3 text-[11px] font-medium uppercase tracking-wide text-muted-foreground/70">{label}</div>;
}

function Row({
  onOpen,
  name,
  role,
  line,
  color,
  dot,
  avatar,
  action,
  first = true,
  dim = false
}: {
  action?: { label: string; run: () => void };
  onOpen: () => void;
  name: string;
  role: string;
  line: preact.ComponentChildren;
  color: string;
  dot: string;
  avatar: preact.ComponentChildren;
  first?: boolean;
  dim?: boolean;
}) {
  return (
    <div class="group/wrap relative">
      <button
        type="button"
        onClick={onOpen}
        title={copy.huddle.openWorkLog(name)}
        class={`group/row relative flex w-full items-start gap-3 px-4 py-2.5 text-left transition-colors hover:bg-muted/60 ${first ? '' : 'before:absolute before:inset-x-4 before:top-0 before:h-px before:bg-border/70'} ${dim ? 'opacity-70 hover:opacity-100' : ''}`}
      >
        <span class="relative flex shrink-0">
          {avatar}
          <span
            class="absolute -bottom-px -right-px size-2.5 rounded-full border-2 border-background transition-colors duration-300"
            style={{ background: dot }}
          />
        </span>
        <span class="min-w-0 flex-1">
          <span class="flex items-baseline gap-1.5 text-sm font-medium" style={{ color }}>
            {name}
            <span class="text-xs font-normal text-muted-foreground">{role}</span>
          </span>
          <span class="mt-0.5 block truncate text-[12.5px] leading-snug text-muted-foreground">{line}</span>
        </span>
        <ChevronRight
          size={16}
          class="mt-2 shrink-0 text-muted-foreground/50 transition-transform group-hover/row:translate-x-0.5 group-hover/row:text-muted-foreground"
        />
      </button>
      {action && (
        <button
          type="button"
          onClick={action.run}
          class="absolute right-9 top-2.5 rounded-md border bg-card px-2 py-0.5 text-[11px] text-muted-foreground opacity-0 transition-opacity hover:text-foreground focus-visible:opacity-100 group-hover/wrap:opacity-100"
        >
          {action.label}
        </button>
      )}
    </div>
  );
}
