import { FileText } from 'lucide-preact';
import type { ComponentChildren } from 'preact';
import { useState } from 'preact/hooks';
import { memberIdOf, type Actor } from '../../../shared/actor';
import { cn } from '@/lib/utils';
import { chatSlots, type Profile } from '../chat-slots';
import { personaName } from '../state/settings';
import { Popover, PopoverContent, PopoverTrigger } from '../components/ui/popover';
import { Button } from '../components/ui/button';
import { MemberAvatar } from './MemberAvatar';

/** Resolves a profile for an actor (persona or huddle member). */
export function profileForActor(actor: Actor): Profile | undefined {
  if (actor === 'persona') {
    return chatSlots.members?.profileNamed(personaName());
  }

  const memberId = memberIdOf(actor);
  if (!memberId) {
    return undefined;
  }

  return chatSlots.members?.profileOf(memberId);
}

/** Resolves a profile by display name (persona, live member, earlier member, or known expert). */
export function profileForName(name: string): Profile | undefined {
  return chatSlots.members?.profileNamed(name);
}

function ProfileCardBody({ profile, onAction }: { profile: Profile; onAction: () => void }) {
  return (
    <div onClick={(e) => e.stopPropagation()} class="space-y-3">
      <div class="flex items-center gap-3">
        <div class="relative shrink-0">
          <MemberAvatar initials={profile.initials} color={profile.color} size={40} avatar={profile.avatar} />
          {profile.statusDot && (
            <span
              class="pointer-events-none absolute -bottom-0.5 -right-0.5 size-3 rounded-full border-2 border-popover"
              style={{ background: profile.statusDot }}
            />
          )}
        </div>
        <div class="min-w-0 flex-1">
          <div class="flex flex-wrap items-center gap-1.5">
            <span class="truncate text-sm font-semibold" style={{ color: profile.color }}>
              {profile.name}
            </span>
            {profile.role && <span class="rounded-full border px-1.5 py-px text-[11px] font-normal text-muted-foreground">{profile.role}</span>}
          </div>
          {profile.status && <div class="mt-0.5 truncate text-xs text-muted-foreground">{profile.status}</div>}
        </div>
      </div>

      {profile.bio && <p class="text-xs leading-relaxed text-foreground/85">{profile.bio}</p>}

      {profile.action && (
        <Button size="sm" class="w-full" onClick={onAction}>
          <FileText size={13} aria-hidden="true" />
          {profile.action.label}
        </Button>
      )}
    </div>
  );
}

/** A compact, reusable profile card popover for experts, moderators, and future users. */
export function ProfilePopover({
  profile,
  children,
  align = 'start',
  side = 'bottom',
  class: triggerClass,
  title,
  ariaLabel,
  onContextMenu
}: {
  profile: Profile | undefined;
  children: ComponentChildren;
  align?: 'start' | 'center' | 'end';
  side?: 'top' | 'bottom';
  class?: string;
  title?: string;
  ariaLabel?: string;
  onContextMenu?: (e: MouseEvent) => void;
}) {
  const [isOpen, setOpen] = useState(false);

  if (!profile) {
    return <>{children}</>;
  }

  const runAction = () => {
    if (!profile.action) {
      return;
    }

    setOpen(false);
    profile.action.run();
  };

  return (
    <Popover open={isOpen} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          class={cn('cursor-pointer', triggerClass)}
          title={title}
          aria-label={ariaLabel ?? profile.name}
          onClick={(e) => e.stopPropagation()}
          onContextMenu={onContextMenu}
        >
          {children}
        </button>
      </PopoverTrigger>
      <PopoverContent align={align} side={side} collisionPadding={8} class="w-80 space-y-3 rounded-xl p-3.5 shadow-lg">
        <ProfileCardBody profile={profile} onAction={runAction} />
      </PopoverContent>
    </Popover>
  );
}
