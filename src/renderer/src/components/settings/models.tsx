import { Cpu } from 'lucide-preact'
import type { HelperRole } from '../../../../shared/ipc'
import { modelKey, settings, settingsTab } from '@/state'
import { Button } from '../ui/button'
import { Badge } from '../ui/badge'
import { ModelSelect } from '../ModelSelect'
import { tokens } from './advanced'
import { theme } from '../../../../themes/active'

const HELPERS: { role: HelperRole; label: string; set: string; empty: string }[] = [
  { role: 'explore', label: 'Code reading and review', set: 'Used by the explorer and reviewer in Code chats.', empty: 'The explorer and reviewer use the chat model. Pick a smaller one to save cost.' },
  { role: 'research', label: 'Web research', set: 'Used by the researcher that reads web pages.', empty: 'The researcher uses the chat model.' },
  { role: 'quick', label: 'Quick tasks', set: 'Used for chat titles. Also for summaries, when its context window is at least as large as the chat model\'s.', empty: 'Chat titles and summaries use the chat model.' }
]

export function Models() {
  const s = settings.value!
  // The list comes from the providers: Mempengy refreshes it on every load, and the user never adds or removes a model.
  const groups = [...s.providers.filter((p) => s.keys[p.id] || s.authStatus[p.id]?.connected || (p.auth.length === 1 && p.auth[0].kind === 'url')).map((p) => ({ id: p.id, label: p.label })), ...s.customProviders.map((c) => ({ id: c.id, label: c.name }))]
  if (!s.models.length)
    return (
      <div class="flex flex-col items-center gap-3 rounded-lg border border-dashed px-6 py-12 text-center">
        <Cpu size={22} class="text-muted-foreground" />
        <div>
          <div class="text-[13px] font-medium">No models yet</div>
          <div class="mt-0.5 text-xs text-muted-foreground">Connect a provider and its models appear here.</div>
        </div>
        <Button size="sm" variant="outline" onClick={() => (settingsTab.value = 'providers')}>
          Go to Providers
        </Button>
      </div>
    )
  return (
    <div class="grid gap-5">
      <section>
        <h4 class="mb-1.5 px-1 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">Default model</h4>
        <ModelSelect variant="field" />
        <p class="mt-1.5 px-1 text-xs text-muted-foreground">Used for Work and Code chats. The picker in the chat box can switch it any time.</p>
      </section>
      <section>
        <h4 class="mb-1.5 px-1 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">Helper models</h4>
        <div class="grid gap-3">
          {HELPERS.map((h) => (
            <div key={h.role}>
              <div class="mb-1 px-1 text-xs font-medium">{h.label}</div>
              <ModelSelect variant="field" helper={h.role} />
              <p class="mt-1 px-1 text-xs text-muted-foreground">{s.helperModels[h.role] ? h.set : h.empty}</p>
            </div>
          ))}
        </div>
        <p class="mt-2 px-1 text-xs text-muted-foreground">A smaller, cheaper model is usually enough for these. Helpers run at the model's default setting.</p>
      </section>
      <section>
        <h4 class="mb-1.5 px-1 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">All models</h4>
        <div class="grid gap-3">
          {groups.map((g) => {
            const ms = s.models.filter((m) => m.provider === g.id)
            if (!ms.length) return null
            return (
              <div key={g.id}>
                <h5 class="mb-1 px-1 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">{g.label}</h5>
                <div class="divide-y overflow-hidden rounded-lg border bg-card">
                  {ms.map((m) => {
                    const active = modelKey(m) === s.activeModel
                    return (
                      <div key={modelKey(m)} class="flex items-center gap-2 pr-2">
                        <div class="min-w-0 flex-1 truncate px-3.5 py-2.5 font-mono text-xs">{m.id}</div>
                        {m.contextWindow && <span class="shrink-0 text-[11px] tabular-nums text-muted-foreground">{tokens(m.contextWindow)}</span>}
                        {active && <Badge variant="primary">Default</Badge>}
                      </div>
                    )
                  })}
                </div>
              </div>
            )
          })}
          <p class="px-1 text-xs text-muted-foreground">{theme.brand.shortName} asks each provider for its models on every launch, so this list always matches what your keys can use.</p>
        </div>
      </section>
    </div>
  )
}
