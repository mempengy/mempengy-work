import { Check, ChevronDown, ChevronRight, Search } from 'lucide-preact'
import { useRef, useState } from 'preact/hooks'
import { modelKey, providerLabel, selectModelVariant, settings, settingsOpen, settingsTab, updateSettings } from '@/state'
import { Button } from './ui/button'
import { Menu, MenuContent, MenuItem, MenuLabel, MenuSeparator, MenuTrigger } from './ui/menu'

/** Searchable model dropdown shared by the chat composer and Settings → Models. Models with variants expand inline so each choice is directly clickable. */
export function ModelSelect({ variant }: { variant: 'toolbar' | 'field' }) {
  const s = settings.value
  const [q, setQ] = useState('')
  const [open, setOpen] = useState(false)
  const [expandedModel, setExpandedModel] = useState<string | null>(null)
  const input = useRef<HTMLInputElement>(null)
  if (!s) return null
  const active = s.models.find((m) => modelKey(m) === s.activeModel)
  const needle = q.trim().toLowerCase()
  const models = s.models.filter((m) => m.id.toLowerCase().includes(needle) || providerLabel(m.provider).toLowerCase().includes(needle))
  const providers = [...new Set(models.map((m) => m.provider))]
  const label = (m: typeof active) => {
    if (!m) return 'Choose a model'
    const v = s.activeVariants?.[modelKey(m)] ?? ''
    return m.variants?.length ? `${m.id} · ${v || 'Default'}` : m.id
  }
  return (
    <Menu open={open} onOpenChange={(next) => {
      setOpen(next)
      if (!next) {
        setQ('')
        setExpandedModel(null)
      }
    }}>
      <MenuTrigger asChild>
        {variant === 'toolbar' ? (
          <Button variant="ghost" size="sm" class="max-w-52">
            <span class="truncate">{label(active)}</span> <ChevronDown size={12} />
          </Button>
        ) : (
          <Button variant="outline" class="w-full justify-between font-normal">
            <span class="min-w-0 truncate font-mono text-xs">{active ? `${providerLabel(active.provider)} · ${label(active)}` : 'Choose a model'}</span>
            <ChevronDown size={13} class="shrink-0 text-muted-foreground" />
          </Button>
        )}
      </MenuTrigger>
      <MenuContent align={variant === 'field' ? 'end' : 'start'} class={variant === 'field' ? 'w-(--radix-dropdown-menu-trigger-width)' : 'w-80'} onOpenAutoFocus={(e) => (e.preventDefault(), input.current?.focus())}>
        <div class="relative mb-1">
          <Search size={13} class="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground" />
          <input
            ref={input}
            class="h-8 w-full rounded-md border bg-card px-2 pl-8 text-[13px] outline-none placeholder:text-muted-foreground/70"
            placeholder="Search models…"
            aria-label="Search models"
            value={q}
            onInput={(e) => setQ((e.target as HTMLInputElement).value)}
            onKeyDown={(e) => e.stopPropagation()}
          />
        </div>
        <div class="max-h-72 overflow-y-auto">
          {s.models.length === 0 && <div class="px-2 py-2 text-xs text-muted-foreground">No models yet. Connect a provider and they'll show up here.</div>}
          {s.models.length > 0 && models.length === 0 && <div class="px-2 py-2 text-xs text-muted-foreground">Nothing matches “{q}”.</div>}
          {providers.map((p, i) => (
            <div key={p}>
              {i > 0 && <MenuSeparator />}
              <MenuLabel>{providerLabel(p)}</MenuLabel>
              {models.filter((m) => m.provider === p).map((m) => {
                const key = modelKey(m)
                const selected = key === s.activeModel
                const v = s.activeVariants?.[key] ?? ''
                if (!m.variants?.length)
                  return (
                    <MenuItem key={key} onSelect={() => updateSettings({ activeModel: key })}>
                      <div class="min-w-0 flex-1 truncate font-mono text-xs">{m.id}</div>
                      {selected && <Check size={13} class="text-primary" />}
                    </MenuItem>
                  )
                const pick = (variant: string) => {
                  void selectModelVariant(key, variant)
                  setOpen(false)
                }
                const expanded = expandedModel === key
                return (
                  <div key={key}>
                    <button
                      type="button"
                      aria-expanded={expanded}
                      class="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[13px] outline-none transition-colors hover:bg-accent focus-visible:bg-accent"
                      onClick={() => setExpandedModel(expanded ? null : key)}
                    >
                      <span class="min-w-0 flex-1 truncate font-mono text-xs">
                        {m.id}
                        <span class="text-muted-foreground"> {v || 'Default'}</span>
                      </span>
                      {selected && <Check size={13} class="text-primary" />}
                      <ChevronRight size={12} class={`shrink-0 text-muted-foreground transition-transform ${expanded ? 'rotate-90' : ''}`} />
                    </button>
                    {expanded && (
                      <div class="ml-3 border-l border-border/70 py-0.5 pl-2">
                        <MenuLabel>Variant</MenuLabel>
                        <button type="button" class="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[12px] outline-none transition-colors hover:bg-accent focus-visible:bg-accent" onClick={() => pick('')}>
                          <span class="flex-1">Default</span>
                          {!v && <Check size={13} class="text-primary" />}
                        </button>
                        {m.variants.map((x) => (
                          <button key={x} type="button" class="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left font-mono text-[12px] outline-none transition-colors hover:bg-accent focus-visible:bg-accent" onClick={() => pick(x)}>
                            <span class="flex-1">{x}</span>
                            {v === x && <Check size={13} class="text-primary" />}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
          ))}
        </div>
        <MenuSeparator />
        <MenuItem onSelect={() => ((settingsTab.value = 'providers'), (settingsOpen.value = true))}>Connect a provider…</MenuItem>
      </MenuContent>
    </Menu>
  )
}
