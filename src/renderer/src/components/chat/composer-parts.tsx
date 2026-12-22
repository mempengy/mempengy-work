import { Check, ChevronDown, ClipboardList, GitFork, Info, Shield, TriangleAlert, Users } from 'lucide-preact';
import { useRef, useState } from 'preact/hooks';
import { PERMISSION_MODES, type PermissionMode } from '../../../../shared/events';
import {
  activeThread,
  appMode,
  draftHuddle,
  draftPlan,
  effectivePermission,
  providerLabel,
  providerUsage,
  refreshProviderUsage,
  setHuddleMode,
  setPlanMode,
  setThreadPermission,
  settings,
  settingsOpen,
  settingsTab,
  updateSettings,
  usageLoading
} from '@/state';
import { cn } from '@/lib/utils';
import { huddle } from '../../huddle/state';
import { Button } from '../ui/button';
import { Menu, MenuContent, MenuItem, MenuLabel, MenuSeparator, MenuTrigger } from '../ui/menu';
import { Popover, PopoverContent, PopoverTrigger } from '../ui/popover';
import { Tip } from '../ui/tooltip';
import { ModelSelect } from '../ModelSelect';
import { UsageWindowRows, barTone, peakWindow, textTone } from '../usage-windows';
import { personaName } from '../../state';
import { copy } from '../../../../themes/active';
import { parseModelRef } from '../../../../shared/model-ref';

/** Header fork button with an anchored confirmation popover to prevent accidental forks. */
export function ForkButton({ disabled, onFork }: { disabled: boolean; onFork: () => void | Promise<unknown> }) {
  const [open, setOpen] = useState(false);
  const [forking, setForking] = useState(false);
  const bodyRef = useRef<HTMLDivElement>(null);

  const confirm = async () => {
    if (disabled || forking) {
      return;
    }

    setForking(true);
    try {
      await onFork();
      setOpen(false);
    } finally {
      setForking(false);
    }
  };

  return (
    <Popover open={open} onOpenChange={(next) => !forking && setOpen(next)}>
      <PopoverTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          disabled={disabled}
          aria-label={copy.chat.fork.title}
          title={copy.chat.fork.title}
          class="data-[state=open]:bg-accent data-[state=open]:text-foreground"
        >
          <GitFork size={14} />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        side="bottom"
        class="w-64 p-3"
        onOpenAutoFocus={(e) => {
          e.preventDefault();
          bodyRef.current?.querySelector<HTMLButtonElement>('[data-confirm]')?.focus();
        }}
      >
        <div ref={bodyRef}>
          <div class="text-[13px] font-medium">{copy.chat.fork.confirm}</div>
          <p class="mt-1 text-xs leading-relaxed text-muted-foreground">{copy.chat.fork.detail}</p>
          <div class="mt-3 flex items-center justify-end gap-1.5">
            <Button variant="ghost" size="sm" disabled={forking} onClick={() => setOpen(false)}>
              {copy.common.cancel}
            </Button>
            <Button data-confirm size="sm" disabled={disabled || forking} onClick={() => void confirm()}>
              <GitFork size={12} /> {forking ? copy.chat.fork.forking : copy.chat.fork.title}
            </Button>
          </div>
        </div>
      </PopoverContent>
    </Popover>
  );
}

/** How full the model's context window is, as of the last model call. Opens a short explanation with a Summarize action. */
export function ContextMeter({ used, limit, onCompact, disabled }: { used: number; limit: number; onCompact: () => void; disabled: boolean }) {
  const pct = Math.min(100, Math.max(0, Math.round((used / limit) * 100)));
  const left = Math.max(0, limit - used);

  return (
    <Menu>
      <MenuTrigger asChild>
        <button
          type="button"
          aria-label={copy.chat.context.title}
          title={copy.chat.context.label(pct)}
          class="no-drag flex h-7 items-center justify-center rounded-md px-1.5 text-muted-foreground transition-colors hover:bg-accent data-[state=open]:bg-accent"
        >
          <span class="block h-2 w-5 overflow-hidden rounded-full bg-muted-foreground/20 p-[1.5px]">
            <span
              class={cn('block h-full rounded-full transition-[width,background-color] duration-400 ease-[var(--ease)]', barTone(pct))}
              style={{ width: `${pct}%` }}
            />
          </span>
        </button>
      </MenuTrigger>
      <MenuContent align="end" side="bottom" class="w-72 p-0">
        <div class="p-4">
          <div class="flex items-baseline justify-between">
            <span class="text-[13px] font-medium">{copy.chat.context.title}</span>
            <span class={cn('text-xs tabular-nums', textTone(pct))}>{copy.chat.context.full(pct)}</span>
          </div>
          <div class="mt-2 h-1.5 overflow-hidden rounded-full bg-muted">
            <div class={cn('h-full rounded-full transition-[width] duration-500 ease-[var(--ease)]', barTone(pct))} style={{ width: `${Math.max(2, pct)}%` }} />
          </div>
          <p class="mt-2 text-xs tabular-nums text-muted-foreground">
            {copy.chat.context.tokens(used.toLocaleString(), limit.toLocaleString(), left.toLocaleString())}
          </p>
          <p class="mt-2 text-xs leading-relaxed text-muted-foreground">{copy.chat.context.explain(personaName())}</p>
        </div>
        <div class="p-2">
          <MenuSeparator />
          <MenuItem onSelect={onCompact} disabled={disabled} class="w-full justify-start">
            {copy.chat.context.summarizeNow}
          </MenuItem>
        </div>
      </MenuContent>
    </Menu>
  );
}

/** Quota / rate-limit summary for the active model's provider. Shown as a circular ring using the max percentage across all windows. */
export function ProviderUsageMeter() {
  const current = settings.value;
  if (!current?.activeModel) {
    return null;
  }

  const { provider: providerId } = parseModelRef(current.activeModel);
  const meta = current.providers.find((provider) => provider.id === providerId);
  if (!meta?.supportsUsageLimits) {
    return null;
  }

  const usage = providerUsage.value[providerId];
  const peak = peakWindow(usage);
  const loading = !!usageLoading.value[providerId] || !!usageLoading.value['__all__'];
  const pct = peak ? Math.min(100, Math.max(0, Math.round(peak.usedPercent))) : 0;

  return (
    <Menu onOpenChange={(open) => open && void refreshProviderUsage(providerId)}>
      <MenuTrigger asChild>
        <button
          type="button"
          aria-label={copy.chat.usage.limits(providerLabel(providerId))}
          title={peak ? `${providerLabel(providerId)} · ${peak.label}: ${pct}%` : copy.chat.usage.limits(providerLabel(providerId))}
          class="grid size-7 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-accent data-[state=open]:bg-accent"
        >
          <svg width="14" height="14" viewBox="0 0 14 14" class="-rotate-90">
            <circle cx="7" cy="7" r="5.5" fill="none" stroke="currentColor" stroke-opacity="0.2" stroke-width="2" />
            <circle
              cx="7"
              cy="7"
              r="5.5"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
              stroke-linecap="round"
              stroke-dasharray={`${(pct / 100) * 34.56} 34.56`}
              class={peak ? textTone(pct) : ''}
              style={{ transition: 'stroke-dasharray 400ms ease' }}
            />
          </svg>
        </button>
      </MenuTrigger>
      <MenuContent align="end" side="top" class="w-72 p-4">
        <div class="mb-2.5 text-[13px] font-medium">{providerLabel(providerId)}</div>
        <UsageWindowRows usage={usage} loading={loading} onRefresh={() => void refreshProviderUsage(providerId, true)} compact />
      </MenuContent>
    </Menu>
  );
}

// ---------- chrome ----------
export function ModelPicker() {
  return <ModelSelect variant="toolbar" />;
}

/** Plan mode switch for code chats: the agent looks around and proposes a plan, and nothing changes until you approve it. */
export function PlanToggle() {
  const thread = activeThread();
  // On the new-chat page there is no chat yet: the choice is kept and applied when the first message creates it.
  if (thread ? thread.mode !== 'code' : appMode.value !== 'code') {
    return null;
  }

  const on = thread ? thread.plan : draftPlan.value;

  return (
    <Button
      variant="ghost"
      size="sm"
      aria-pressed={on}
      aria-label={copy.chat.planMode.title}
      title={on ? copy.chat.planMode.on : copy.chat.planMode.off}
      class={cn('shrink-0', on && 'bg-primary/10 text-primary hover:text-primary')}
      onClick={() => (thread ? void setPlanMode(thread.id, !thread.plan) : (draftPlan.value = !draftPlan.value))}
    >
      <ClipboardList size={12} class="shrink-0" />
      <span class="@max-md:hidden">{copy.chat.plan.title}</span>
    </Button>
  );
}

/** Huddle mode switch for work chats: the agent decides who joins and starts the huddle; you approve it. Off-limits while a huddle runs. */
export function HuddleToggle() {
  const thread = activeThread();
  if (!settings.value?.huddleEnabled) {
    return null;
  }

  if (thread ? thread.mode !== 'work' : appMode.value !== 'work') {
    return null;
  }

  const live = !!thread && !!huddle.value && huddle.value.status !== 'ended';
  const on = !live && (thread ? thread.huddle : draftHuddle.value);
  const idleTitle = on ? copy.chat.huddleMode.on : copy.chat.huddleMode.off;
  const title = live ? copy.chat.huddleMode.running : idleTitle;

  return (
    <Tip label={title}>
      <Button
        variant="ghost"
        size="sm"
        aria-pressed={on}
        aria-label={copy.chat.huddleMode.title}
        disabled={live}
        class={cn('shrink-0', on && 'bg-primary/10 text-primary hover:text-primary')}
        onClick={() => (thread ? void setHuddleMode(thread.id, !thread.huddle) : (draftHuddle.value = !draftHuddle.value))}
      >
        <Users size={12} class="shrink-0" />
        <span class="@max-md:hidden">{copy.chat.huddleMode.title}</span>
      </Button>
    </Tip>
  );
}

export function PermissionPicker() {
  const currentSettings = settings.value;
  if (!currentSettings) {
    return null;
  }

  const thread = activeThread();
  const current = effectivePermission();
  // In a chat the choice belongs to that chat; on the new-chat page it is the default the next chat starts with.
  const setPermissionFor = (mode: PermissionMode) => (thread ? void setThreadPermission(thread.id, mode) : void updateSettings({ permissionMode: mode }));
  const cur = PERMISSION_MODES.find((mode) => mode.id === current) ?? PERMISSION_MODES[0];

  return (
    <Menu>
      <MenuTrigger asChild>
        <Button
          variant="ghost"
          size="sm"
          aria-label={copy.chat.permissions.label(cur.label)}
          title={cur.label}
          class={cn('min-w-0 shrink', current === 'auto' && 'text-warning hover:text-warning')}
        >
          {current === 'auto' ? <TriangleAlert size={12} class="shrink-0" /> : <Shield size={12} class="hidden shrink-0 @max-md:block" />}
          <span class="truncate @max-md:hidden">{cur.label}</span> <ChevronDown size={12} class="shrink-0" />
        </Button>
      </MenuTrigger>
      <MenuContent side="top" class="w-60">
        <MenuLabel>{thread ? copy.chat.permissions.thisChat : copy.chat.permissions.newChats}</MenuLabel>
        {PERMISSION_MODES.map((mode) => (
          <MenuItem key={mode.id} onSelect={() => setPermissionFor(mode.id)} class="items-center">
            <span class={cn('min-w-0 flex-1 truncate font-medium', mode.id === 'auto' && 'text-warning')}>{mode.label}</span>
            {mode.id === current && <Check size={13} class="shrink-0 text-primary" />}
            <Tip label={mode.hint(personaName())}>
              <span
                class="grid size-5 shrink-0 place-items-center rounded text-muted-foreground/70 hover:text-foreground"
                aria-label={mode.hint(personaName())}
                onClick={(e) => e.stopPropagation()}
              >
                <Info size={12} />
              </span>
            </Tip>
          </MenuItem>
        ))}
        {!currentSettings.sandbox.enabled && current === 'auto' && (
          <>
            <MenuSeparator />
            <div class="px-2 py-1.5 text-xs text-warning">{copy.chat.permissions.sandboxOff}</div>
          </>
        )}
      </MenuContent>
    </Menu>
  );
}

export function Setup({ class: cls }: { class?: string } = {}) {
  const current = settings.value;
  if (!current || current.models.length > 0) {
    return null;
  }

  return (
    <div
      class={cn(
        'enter mx-auto mb-2.5 flex max-w-3xl flex-wrap items-center gap-2.5 rounded-xl border border-primary/20 bg-primary/[0.04] px-3.5 py-2 text-[13px]',
        cls
      )}
    >
      <Info size={14} class="shrink-0 text-primary" />
      <span class="flex-1 text-muted-foreground">{copy.chat.model.needed(personaName())}</span>
      <Button
        size="sm"
        variant="outline"
        class="rounded-lg shadow-card"
        onClick={() => {
          settingsTab.value = 'providers';

          return (settingsOpen.value = true);
        }}
      >
        {copy.chat.model.connect}
      </Button>
    </div>
  );
}

export const CHIP = {
  thinking: [copy.chat.status.thinking, 'primary'],
  summarizing: [copy.chat.status.summarizingShort, 'primary'],
  working: [copy.chat.status.workingShort, 'primary'],
  approval: [copy.chat.status.needsApproval, 'warning'],
  asking: [copy.chat.status.waitingForYou, 'warning'],
  done: [copy.common.done, 'success'],
  stopped: [copy.chat.plan.stopped, 'muted'],
  error: [copy.chat.status.error, 'danger']
} as const;
