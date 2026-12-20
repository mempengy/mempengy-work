import { Check, ChevronDown, ClipboardList, Info, Shield, TriangleAlert } from 'lucide-preact'
import { PERMISSION_MODES, type PermissionMode } from '../../../../shared/events'
import { summarize } from '../../../../shared/policy'
import { activeThread, appMode, draftPlan, effectivePermission, setPlanMode, setThreadPermission, settings, settingsOpen, settingsTab, updateSettings } from '@/state'
import { cn } from '@/lib/utils'
import { Button } from '../ui/button'
import { Menu, MenuContent, MenuItem, MenuLabel, MenuSeparator, MenuTrigger } from '../ui/menu'
import { ModelSelect } from '../ModelSelect'
import { wants } from './tool-display'

/** How full the model's context window is, as of the last model call. Opens a short explanation with a Summarize action. */
export function ContextMeter({ used, limit, onCompact, disabled }: { used: number; limit: number; onCompact: () => void; disabled: boolean }) {
  const pct = Math.min(100, Math.round((used / limit) * 100))
  const hot = pct >= 75
  const left = Math.max(0, limit - used)
  return (
    <Menu>
      <MenuTrigger asChild>
        <button type="button" aria-label="Context window" class="grid size-7 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-accent data-[state=open]:bg-accent">
          <svg width="14" height="14" viewBox="0 0 14 14" class="-rotate-90">
            <circle cx="7" cy="7" r="5.5" fill="none" stroke="currentColor" stroke-opacity="0.2" stroke-width="2" />
            <circle cx="7" cy="7" r="5.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-dasharray={`${(pct / 100) * 34.56} 34.56`} class={hot ? 'text-warning' : ''} style={{ transition: 'stroke-dasharray 400ms ease' }} />
          </svg>
        </button>
      </MenuTrigger>
      <MenuContent align="end" side="top" class="w-72 p-0">
        <div class="p-4">
          <div class="flex items-baseline justify-between">
            <span class="text-[13px] font-medium">Context window</span>
            <span class="text-xs tabular-nums text-muted-foreground">{pct}% full</span>
          </div>
          <div class="mt-2 h-1.5 overflow-hidden rounded-full bg-muted">
            <div class={cn('h-full rounded-full transition-[width] duration-500 ease-[var(--ease)]', hot ? 'bg-warning' : 'bg-primary')} style={{ width: `${Math.max(2, pct)}%` }} />
          </div>
          <p class="mt-2 text-xs tabular-nums text-muted-foreground">
            {used.toLocaleString()} of {limit.toLocaleString()} tokens used, about {left.toLocaleString()} left.
          </p>
          <p class="mt-2 text-xs leading-relaxed text-muted-foreground">
            When the context gets full, Mempengy summarizes older messages so the chat can continue. Your full history stays available.
          </p>
        </div>
        <div class="p-2">
          <MenuSeparator />
          <MenuItem onSelect={onCompact} disabled={disabled} class="w-full justify-start">
            Summarize now
          </MenuItem>
        </div>
      </MenuContent>
    </Menu>
  )
}

// ---------- chrome ----------
export function ModelPicker() {
  return <ModelSelect variant="toolbar" />
}

/** Plan mode switch for code chats: the agent looks around and proposes a plan, and nothing changes until you approve it. */
export function PlanToggle() {
  const t = activeThread()
  // On the new-chat page there is no chat yet: the choice is kept and applied when the first message creates it.
  if (t ? t.mode !== 'code' : appMode.value !== 'code') return null
  const on = t ? t.plan : draftPlan.value
  return (
    <Button variant="ghost" size="sm" aria-pressed={on} aria-label="Plan mode" title={on ? 'Plan mode is on: nothing changes until you approve the plan' : 'Turn on plan mode: explore and propose a plan before changing anything'} class={cn('shrink-0', on && 'bg-primary/10 text-primary hover:text-primary')} onClick={() => (t ? void setPlanMode(t.id, !t.plan) : (draftPlan.value = !draftPlan.value))}>
      <ClipboardList size={12} class="shrink-0" />
      <span class="@max-md:hidden">Plan</span>
    </Button>
  )
}

export function PermissionPicker() {
  const s = settings.value
  if (!s) return null
  const t = activeThread()
  const current = effectivePermission()
  // In a chat the choice belongs to that chat; on the new-chat page it is the default the next chat starts with.
  const setPermissionFor = (m: PermissionMode) => (t ? void setThreadPermission(t.id, m) : void updateSettings({ permissionMode: m }))
  const cur = PERMISSION_MODES.find((m) => m.id === current) ?? PERMISSION_MODES[0]
  return (
    <Menu>
      <MenuTrigger asChild>
        <Button variant="ghost" size="sm" aria-label={`Permissions: ${cur.label}`} title={cur.label} class={cn('min-w-0 shrink', current === 'auto' && 'text-warning hover:text-warning')}>
          {current === 'auto' ? <TriangleAlert size={12} class="shrink-0" /> : <Shield size={12} class="hidden shrink-0 @max-md:block" />}
          <span class="truncate @max-md:hidden">{cur.label}</span> <ChevronDown size={12} class="shrink-0" />
        </Button>
      </MenuTrigger>
      <MenuContent side="top" class="w-72">
        <MenuLabel>{t ? 'When Mempengy wants to act in this chat' : 'When Mempengy wants to act in new chats'}</MenuLabel>
        {PERMISSION_MODES.map((m) => (
          <MenuItem key={m.id} onSelect={() => setPermissionFor(m.id)} class="items-start">
            <div class="min-w-0 flex-1">
              <div class={cn('font-medium', m.id === 'auto' && 'text-warning')}>{m.label}</div>
              <div class="text-xs text-muted-foreground">{m.hint}</div>
            </div>
            {m.id === current && <Check size={13} class="mt-0.5 text-primary" />}
          </MenuItem>
        ))}
        <MenuSeparator />
        <div class="space-y-0.5 px-2 py-1.5 text-xs">
          {summarize(current).map((r) => {
            const asks = r.status === 'asks' || (r.status === 'mixed' && current === 'ask')
            return (
              <div key={r.label} class="flex justify-between gap-3">
                <span class="min-w-0 text-muted-foreground">
                  {r.label}
                  {r.except && <span class="block text-[11px] opacity-70">{r.except}</span>}
                </span>
                <span class={cn('shrink-0', asks ? 'font-medium' : 'text-muted-foreground')}>{asks ? 'Asks' : 'Runs'}</span>
              </div>
            )
          })}
        </div>
        <MenuSeparator />
        <div class={cn('px-2 py-1.5 text-xs', !s.sandbox.enabled && current === 'auto' ? 'text-warning' : 'text-muted-foreground')}>
          {s.sandbox.enabled ? (s.sandbox.network ? 'Commands run in a sandbox with internet access.' : (s.sandbox.registries ? 'Commands run in a sandbox with no internet except package registries.' : 'Commands run in a sandbox with no internet.')) : 'The sandbox is off. You can turn it on in Settings, under Advanced.'}{' '}
          Changes take effect on your next message.
        </div>
      </MenuContent>
    </Menu>
  )
}

export function Setup() {
  const s = settings.value
  if (!s || s.models.length > 0) return null
  return (
    <div class="enter mx-auto mb-2 flex max-w-3xl flex-wrap items-center gap-2 rounded-lg border bg-muted/50 px-3 py-2 text-[13px]">
      <Info size={14} class="text-primary" />
      <span class="flex-1">Mempengy needs a model to think with. Connect a provider to start.</span>
      <Button size="sm" variant="outline" onClick={() => ((settingsTab.value = 'providers'), (settingsOpen.value = true))}>
        Connect a provider
      </Button>
    </div>
  )
}

export const CHIP = {
  thinking: ['Thinking', 'primary'],
  summarizing: ['Summarizing', 'primary'],
  working: ['Working', 'primary'],
  approval: ['Needs approval', 'warning'],
  asking: ['Waiting for you', 'warning'],
  done: ['Done', 'success'],
  stopped: ['Stopped', 'muted'],
  error: ['Error', 'danger']
} as const
