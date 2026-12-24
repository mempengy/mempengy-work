import { FileText } from 'lucide-preact';
import type { ComponentChildren } from 'preact';
import { useState } from 'preact/hooks';
import { memberIdOf, type Actor } from '../../../shared/actor';
import { cn } from '@/lib/utils';
import { usePaneThreadId } from '@/pane-context';
import { chatSlots, type Profile } from '../chat-slots';
import { personaName } from '../state/settings';
import { Popover, PopoverContent, PopoverTrigger } from '../components/ui/popover';
import { Button } from '../components/ui/button';
import { MemberAvatar } from './MemberAvatar';

/** Resolves a profile for an actor (persona or huddle member). */
export function profileForActor(actor: Actor, threadId?: string | null): Profile | undefined {
  if (actor === 'persona') {
    return chatSlots.members?.profileNamed(personaName(), threadId);
  }

  const memberId = memberIdOf(actor);
  if (!memberId) {
    return undefined;
  }

  return chatSlots.members?.profileOf(memberId);
}

/** Resolves a profile by display name (persona, live member, earlier member, or known expert). */
export function profileForName(name: string, threadId?: string | null): Profile | undefined {
  return chatSlots.members?.profileNamed(name, threadId);
}

/**
 * A "@Name" in the text: a huddle member of the chat in this split pane opens their card, drawn in their colour unless
 * `color` gives one. Anyone else is drawn in bold.
 */
export function MentionName({ name, color, children }: { name: string; color?: string; children: ComponentChildren }) {
  const profile = profileForName(name, usePaneThreadId());
  const shownColor = color ?? profile?.color;
  if (profile) {
    return (
      <ProfilePopover profile={profile} class="inline font-semibold no-underline">
        <span class="hover:underline" style={{ color: shownColor }}>
          {children}
        </span>
      </ProfilePopover>
    );
  }

  return <span style={{ color: shownColor, fontWeight: 600 }}>{children}</span>;
}

function ProfileCardBody({ profile, onAction }: { profile: Profile; onAction: () => void }) {
  return (
    <div onClick={(e) => e.stopPropagation()} class="space-y-3">
      <div class="flex items-center gap-3">
        <MemberAvatar initials={profile.initials} color={profile.color} size={40} avatar={profile.avatar} />
        <div class="min-w-0 flex-1">
          <div class="truncate text-sm font-semibold leading-snug" style={{ color: profile.color }}>
            {profile.name}
          </div>
          {profile.role && <div class="mt-0.5 truncate text-xs text-muted-foreground">{profile.role}</div>}
        </div>
      </div>

      {profile.status && (
        <div class="flex items-center gap-2 rounded-md border bg-muted/40 px-2.5 py-1.5 text-xs text-muted-foreground">
          {profile.statusDot && <span class="size-2 shrink-0 rounded-full transition-colors duration-300" style={{ background: profile.statusDot }} />}
          <span class="truncate">{profile.status}</span>
        </div>
      )}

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
      <PopoverContent align={align} side={side} collisionPadding={8} class="w-80 space-y-3 rounded-2xl p-3.5 shadow-lg">
        <ProfileCardBody profile={profile} onAction={runAction} />
      </PopoverContent>
    </Popover>
  );
}
