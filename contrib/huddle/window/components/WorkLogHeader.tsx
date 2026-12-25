import { Check, Loader2, X } from 'lucide-preact';
import { ContextMeter } from '../../../../src/renderer/src/components/chat/composer-parts';
import { MemberAvatar } from '../../../../src/renderer/src/actors/MemberAvatar';
import { copy } from '../../../../src/themes/active';
import type { AvatarLook } from '../../../../src/themes/avatar-ids';
import { huddleCopy } from '../../copy';

export type WorkLogState = 'working' | 'summarizing' | 'idle' | 'done' | 'blocked';

const STATE_LABEL: Record<WorkLogState, string> = {
  working: copy.common.working,
  summarizing: copy.chat.status.summarizing,
  idle: huddleCopy.status.idle,
  done: copy.common.done,
  blocked: huddleCopy.status.blocked
};

/** The head of a work log, the same for the moderator and for each expert: the penguin, the name with its role, what it is doing, and where it stands. */
export function WorkLogHeader({
  look,
  role,
  line,
  state,
  usage
}: {
  look: { initials: string; color: string; name: string; avatar?: AvatarLook };
  role: 'Moderator' | 'Expert';
  line: string;
  state: WorkLogState;
  usage?: { input: number; limit: number };
}) {
  return (
    <div class="flex shrink-0 items-center gap-3 border-b px-6 py-4">
      <MemberAvatar initials={look.initials} color={look.color} size={32} working={state === 'working' || state === 'summarizing'} avatar={look.avatar} />
      <div class="min-w-0">
        <div class="text-sm font-semibold" style={{ color: look.color }}>
          {look.name} <span class="ml-1 rounded-full border px-1.5 py-px text-[10px] font-medium uppercase tracking-wide text-muted-foreground">{role}</span>
        </div>
        <div class="truncate text-xs text-muted-foreground">{line}</div>
      </div>
      <span class="ml-auto flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground">
        {usage && <ContextMeter used={usage.input} limit={usage.limit} owner={look.name} />}
        <StateIcon state={state} />
        {STATE_LABEL[state]}
      </span>
    </div>
  );
}

function StateIcon({ state }: { state: WorkLogState }) {
  if (state === 'working' || state === 'summarizing') {
    return <Loader2 size={12} class="animate-spin text-primary" />;
  }

  if (state === 'blocked') {
    return <X size={12} class="text-destructive" />;
  }

  return <Check size={12} class={state === 'done' ? 'text-success' : 'text-muted-foreground/60'} />;
}
