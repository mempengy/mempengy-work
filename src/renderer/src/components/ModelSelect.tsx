import { Check, ChevronDown, Search } from 'lucide-preact'
import { useRef, useState } from 'preact/hooks'
import { modelKey, providerLabel, setVariant, settings, settingsOpen, settingsTab, updateSettings } from '@/state'
import { Button } from './ui/button'
import { Menu, MenuContent, MenuItem, MenuLabel, MenuSeparator, MenuSub, MenuSubContent, MenuSubTrigger, MenuTrigger } from './ui/menu'

/** Searchable model dropdown shared by the chat composer and Settings → Models. A model that offers variants (e.g. reasoning effort) shows its current one inline and opens a nested flyout on hover. */
export function ModelSelect({ variant }: { variant: 'toolbar' | 'field' }) {
  const s = settings.value
  const [q, setQ] = useState('')
  const input = useRef<HTMLInputElement>(null)
  if (!s) return null
  const active = s.models.find((m) => modelKey(m) === s.activeModel)
  const needle = q.trim().toLowerCase()
  const models = s.models.filter((m) => m.id.toLowerCase().includes(needle) || providerLabel(m.provider).toLowerCase().includes(needle))
  const providers = [...new Set(models.map((m) => m.provider))]
  const label = (m: typeof active) => {
    if (!m) return 'Choose a model'
    const v = s.activeVariants?.[modelKey(m)] ?? ''
    return v ? `${m.id} · ${v}` : m.id
  }
  return (
    <Menu onOpenChange={(open) => !open && setQ('')}>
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
          {s.models.length === 0 && <div class="px-2 py-2 text-xs text-muted-foreground">No models yet. Connect a provider to get some.</div>}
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
                // A row with variants opens its own flyout on hover; clicking the row (or a variant inside) also selects the model.
                const pick = async (variant: string) => {
                  await updateSettings({ activeModel: key })
                  await setVariant(key, variant)
                }
                return (
                  <MenuSub key={key}>
                    <MenuSubTrigger onClick={() => !selected && updateSettings({ activeModel: key })}>
                      <span class="min-w-0 flex-1 truncate font-mono text-xs">
                        {m.id}
                        {v && <span class="text-muted-foreground"> {v}</span>}
                      </span>
                      {selected && <Check size={13} class="text-primary" />}
                    </MenuSubTrigger>
                    <MenuSubContent class="max-h-72 min-w-40 overflow-y-auto">
                      <MenuLabel>Variant</MenuLabel>
                      <MenuItem onSelect={() => pick('')} class="text-[12px]">
                        <span class="flex-1">Default</span>
                        {selected && !v && <Check size={13} class="text-primary" />}
                      </MenuItem>
                      {m.variants.map((x) => (
                        <MenuItem key={x} onSelect={() => pick(x)} class="font-mono text-[12px]">
                          <span class="flex-1">{x}</span>
                          {selected && v === x && <Check size={13} class="text-primary" />}
                        </MenuItem>
                      ))}
                    </MenuSubContent>
                  </MenuSub>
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
