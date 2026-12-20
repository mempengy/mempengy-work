import { Briefcase, Check, ChevronDown, Code, Info, Shield, TriangleAlert } from 'lucide-preact'
import { PERMISSION_MODES, THREAD_MODES } from '../../../../shared/events'
import { activeId, activeThread, draftMode, settings, settingsOpen, settingsTab, updateSettings } from '@/state'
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

const MODE_ICON = { work: Briefcase, code: Code }

/** What the chat is for. Chosen before the first message; once the chat exists its mode is fixed and shown here as a label. */
export function ModePicker() {
  const drafting = !activeId.value
  const current = drafting ? draftMode.value : (activeThread()?.mode ?? 'work')
  const cur = THREAD_MODES.find((m) => m.id === current) ?? THREAD_MODES[0]
  const Icon = MODE_ICON[cur.id]
  if (!drafting) {
    return (
      <span class="inline-flex h-8 shrink-0 items-center gap-1.5 px-2 text-xs text-muted-foreground" title={`This chat is in ${cur.label} mode`}>
        <Icon size={12} class="shrink-0" />
        <span class="@max-md:hidden">{cur.label}</span>
      </span>
    )
  }
  return (
    <Menu>
      <MenuTrigger asChild>
        <Button variant="ghost" size="sm" aria-label={`Mode: ${cur.label}`} title={cur.label} class="min-w-0 shrink">
          <Icon size={12} class="shrink-0" />
          <span class="truncate @max-md:hidden">{cur.label}</span> <ChevronDown size={12} class="shrink-0" />
        </Button>
      </MenuTrigger>
      <MenuContent side="top" class="w-72">
        <MenuLabel>What this chat is for</MenuLabel>
        {THREAD_MODES.map((m) => {
          const MIcon = MODE_ICON[m.id]
          return (
            <MenuItem key={m.id} onSelect={() => (draftMode.value = m.id)} class="items-start">
              <MIcon size={14} class="mt-0.5 shrink-0 text-muted-foreground" />
              <div class="min-w-0 flex-1">
                <div class="font-medium">{m.label}</div>
                <div class="text-xs text-muted-foreground">{m.hint}</div>
              </div>
              {m.id === current && <Check size={13} class="mt-0.5 text-primary" />}
            </MenuItem>
          )
        })}
        <MenuSeparator />
        <div class="px-2 py-1.5 text-xs text-muted-foreground">The mode is fixed once you send the first message.</div>
      </MenuContent>
    </Menu>
  )
}

export function PermissionPicker() {
  const s = settings.value
  if (!s) return null
  const cur = PERMISSION_MODES.find((m) => m.id === s.permissionMode) ?? PERMISSION_MODES[0]
  return (
    <Menu>
      <MenuTrigger asChild>
        <Button variant="ghost" size="sm" aria-label={`Permissions: ${cur.label}`} title={cur.label} class={cn('min-w-0 shrink', s.permissionMode === 'auto' && 'text-warning hover:text-warning')}>
          {s.permissionMode === 'auto' ? <TriangleAlert size={12} class="shrink-0" /> : <Shield size={12} class="hidden shrink-0 @max-md:block" />}
          <span class="truncate @max-md:hidden">{cur.label}</span> <ChevronDown size={12} class="shrink-0" />
        </Button>
      </MenuTrigger>
      <MenuContent side="top" class="w-72">
        <MenuLabel>When Mempengy wants to act</MenuLabel>
        {PERMISSION_MODES.map((m) => (
          <MenuItem key={m.id} onSelect={() => updateSettings({ permissionMode: m.id })} class="items-start">
            <div class="min-w-0 flex-1">
              <div class={cn('font-medium', m.id === 'auto' && 'text-warning')}>{m.label}</div>
              <div class="text-xs text-muted-foreground">{m.hint}</div>
            </div>
            {m.id === s.permissionMode && <Check size={13} class="mt-0.5 text-primary" />}
          </MenuItem>
        ))}
        <MenuSeparator />
        <div class={cn('px-2 py-1.5 text-xs', !s.sandbox.enabled && s.permissionMode === 'auto' ? 'text-warning' : 'text-muted-foreground')}>
          {s.sandbox.enabled ? (s.sandbox.network ? 'Commands run in a sandbox with internet access.' : 'Commands run in a sandbox with no internet.') : 'The sandbox is off. You can turn it on in Settings, under Advanced.'}{' '}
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
