import { Cpu } from 'lucide-preact'
import { PROVIDERS } from '../../../../shared/ipc'
import { modelKey, settings, settingsTab } from '@/state'
import { Button } from '../ui/button'
import { Badge } from '../ui/badge'
import { ModelSelect } from '../ModelSelect'
import { Providers } from './providers'

export function Models() {
  const s = settings.value!
  // The list comes from the providers: Mempengy refreshes it on every load, and the user never adds or removes a model.
  const groups = [...PROVIDERS.filter((p) => s.keys[p.id] || p.id === 'ollama').map((p) => ({ id: p.id as string, label: p.label })), ...s.customProviders.map((c) => ({ id: c.id, label: c.name }))]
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
        <p class="mt-1.5 px-1 text-xs text-muted-foreground">Used for Work chats. The picker in the chat box can switch it any time.</p>
      </section>
      <section>
        <h4 class="mb-1.5 px-1 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">Code model</h4>
        <ModelSelect variant="field" target="code" />
        <p class="mt-1.5 px-1 text-xs text-muted-foreground">{s.codeModel ? 'Used for Code chats.' : 'Code chats use the same model as Work chats. Pick one to give them their own.'}</p>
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
                    const code = modelKey(m) === s.codeModel
                    return (
                      <div key={modelKey(m)} class="flex items-center gap-2 pr-2">
                        <div class="min-w-0 flex-1 truncate px-3.5 py-2.5 font-mono text-xs">{m.id}</div>
                        {active && <Badge variant="primary">Default</Badge>}
                        {code && <Badge>Code</Badge>}
                      </div>
                    )
                  })}
                </div>
              </div>
            )
          })}
          <p class="px-1 text-xs text-muted-foreground">Mempengy asks each provider for its models on every launch, so this list always matches what your keys can use.</p>
        </div>
      </section>
    </div>
  )
}
