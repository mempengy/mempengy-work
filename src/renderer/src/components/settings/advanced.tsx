import { useEffect, useState } from 'preact/hooks'
import { SEARCH_PROVIDERS, type SearchProviderId } from '../../../../shared/ipc'
import { clearKey, notice, saveKey, settings, updateSettings } from '@/state'
import { cn } from '@/lib/utils'
import { Button } from '../ui/button'
import { api } from '@/api'
import { Input } from '../ui/input'
import { Switch } from '../ui/switch'
import { Dot } from './shared'
import { BUDGET_CHOICES } from '../../../../shared/huddle/hats'
import { errorMessage } from '../../../../shared/errors'
import { personaName } from '../../state'

export const PRESETS = [32_000, 128_000, 200_000, 1_000_000]

export const tokens = (n: number) => (n >= 1_000_000 ? `${+(n / 1_000_000).toFixed(1)}M` : `${Math.round(n / 1000)}k`)

export function WebSearchSettings() {
  const s = settings.value!
  const cur = SEARCH_PROVIDERS.find((p) => p.id === s.search.provider) ?? SEARCH_PROVIDERS[0]
  const [keyDraft, setKeyDraft] = useState('')
  const [urlDraft, setUrlDraft] = useState(s.search.searxngUrl)
  const [busy, setBusy] = useState(false)
  useEffect(() => setUrlDraft(s.search.searxngUrl), [s.search.searxngUrl])
  const select = (provider: SearchProviderId) => void api.settings.setSearch({ provider }).then((r) => (settings.value = r))
  const saveKey = async () => {
    if (!keyDraft.trim() || busy) return
    setBusy(true)
    try {
      settings.value = await api.settings.setSearchKey(cur.id, keyDraft)
      setKeyDraft('')
      notice.value = null
    } catch (e) {
      notice.value = errorMessage(e)
    } finally {
      setBusy(false)
    }
  }
  const clearKey = async () => {
    settings.value = await api.settings.clearSearchKey(cur.id)
  }
  const saveUrl = async () => {
    settings.value = await api.settings.setSearch({ searxngUrl: urlDraft })
  }
  return (
    <section>
      <h4 class="text-[13px] font-medium">Web search</h4>
      <p class="mt-0.5 text-xs text-muted-foreground">Choose how {personaName()} searches the web. Keys stay on this Mac.</p>
      <div class="mt-3 space-y-3 rounded-lg border bg-card p-3.5">
        <div class="flex flex-wrap gap-1.5">
          {SEARCH_PROVIDERS.map((p) => (
            <button
              key={p.id}
              class={cn('h-7 rounded-md border px-2.5 text-xs transition-colors', cur.id === p.id ? 'border-primary bg-primary/10 text-primary' : 'hover:bg-accent')}
              aria-pressed={cur.id === p.id}
              onClick={() => select(p.id)}
            >
              {p.label}
            </button>
          ))}
        </div>
        <p class="text-xs text-muted-foreground">{cur.docs}</p>
        {cur.needsKey && (
          <div class="space-y-2">
            <div class="flex items-center gap-2 text-xs text-muted-foreground">
              <Dot on={s.search.keys[cur.id]} />
              <span>{s.search.keys[cur.id] ? 'API key saved' : 'No API key saved yet'}</span>
              {s.search.keys[cur.id] && (
                <Button size="sm" variant="ghost" class="ml-auto h-6 px-2 text-xs" onClick={() => void clearKey()}>
                  Remove key
                </Button>
              )}
            </div>
            <div class="flex gap-2">
              <Input
                class="h-8 text-xs"
                type="password"
                autocomplete="off"
                spellcheck={false}
                placeholder={`API key (${cur.hint})`}
                value={keyDraft}
                onInput={(e) => setKeyDraft((e.target as HTMLInputElement).value)}
                onKeyDown={(e) => e.key === 'Enter' && void saveKey()}
              />
              <Button size="sm" disabled={!keyDraft.trim() || busy} onClick={() => void saveKey()}>
                {s.search.keys[cur.id] ? 'Replace' : 'Save'}
              </Button>
            </div>
          </div>
        )}
        {cur.needsUrl && (
          <div class="flex gap-2">
            <Input
              class="h-8 text-xs"
              type="url"
              spellcheck={false}
              placeholder={cur.hint}
              value={urlDraft}
              onInput={(e) => setUrlDraft((e.target as HTMLInputElement).value)}
              onBlur={() => void saveUrl()}
              onKeyDown={(e) => e.key === 'Enter' && void saveUrl()}
            />
            <Button size="sm" variant="outline" onClick={() => void saveUrl()}>
              Save URL
            </Button>
          </div>
        )}
      </div>
    </section>
  )
}

export function Advanced() {
  const s = settings.value!
  const model = s.activeModel
  const modelEntry = s.models.find((m) => `${m.provider}:${m.id}` === model)
  const detectedCtx = modelEntry?.contextWindow
  const cur = s.contextLimits[model] ?? 0
  const [v, setV] = useState('')
  useEffect(() => setV(cur ? String(cur) : ''), [model, cur])
  const set = (n: number) => void api.settings.setContextLimit(model, n).then((r) => (settings.value = r))
  const setSandbox = (patch: Partial<typeof s.sandbox>) => void updateSettings({ sandbox: { ...s.sandbox, ...patch } })
  return (
    <div class="space-y-6">
      <section>
        <h4 class="text-[13px] font-medium">Command sandbox</h4>
        <p class="mt-0.5 text-xs text-muted-foreground">Keeps commands inside this chat's workspace. Your passwords and personal files stay out of reach.{s.sandboxAvailable ? '' : ' Not available on this platform.'}</p>
        <div class="mt-3 divide-y rounded-lg border bg-card">
          <div class="flex items-center gap-3 px-3.5 py-3">
            <div class="min-w-0 flex-1">
              <div class="text-[13px] font-medium">Enable command sandbox</div>
              <div class="text-xs text-muted-foreground">
                {s.sandboxAvailable
                  ? 'Writes are limited to the workspace and temp folder; credentials and Mempengy secrets are hidden.'
                  : 'No sandbox engine is available. Commands will fail unless you turn this off or allow them unsandboxed.'}
              </div>
            </div>
            <Switch on={s.sandbox.enabled} onChange={(enabled) => setSandbox({ enabled })} label="Enable command sandbox" />
          </div>
          <div class="flex items-center gap-3 px-3.5 py-3">
            <div class="min-w-0 flex-1">
              <div class={cn('text-[13px] font-medium', !s.sandbox.enabled && 'text-muted-foreground')}>Allow network access</div>
              <div class="text-xs text-muted-foreground">Off by default. When off, commands that need the internet ask for your permission once.</div>
            </div>
            <Switch on={s.sandbox.network} onChange={(network) => setSandbox({ network })} label="Allow network access" disabled={!s.sandbox.enabled} />
          </div>
          <div class="flex items-center gap-3 px-3.5 py-3">
            <div class="min-w-0 flex-1">
              <div class={cn('text-[13px] font-medium', (!s.sandbox.enabled || s.sandbox.network) && 'text-muted-foreground')}>Allow package registries</div>
              <div class="text-xs text-muted-foreground">
                {s.sandbox.network ? 'Not needed while network access is allowed.' : 'With network access off, installs can still reach npm, PyPI, Maven, Gradle, Go, Cargo and RubyGems, and nothing else.'}
              </div>
            </div>
            <Switch on={s.sandbox.registries !== false} onChange={(registries) => setSandbox({ registries })} label="Allow package registries" disabled={!s.sandbox.enabled || s.sandbox.network} />
          </div>
        </div>
      </section>
      <WebSearchSettings />
      <section>
        <h4 class="text-[13px] font-medium">Huddle token budget</h4>
        <p class="mt-0.5 text-xs text-muted-foreground">A huddle pauses and asks before it goes past this many tokens, counting every member. It applies to huddles you start from now on.</p>
        <div class="mt-3 flex flex-wrap items-center gap-1.5 rounded-lg border bg-card p-3.5">
          {[...new Set([...BUDGET_CHOICES, s.huddleBudget])].sort((a, b) => a - b).map((n) => (
            <button key={n} class={cn('h-7 rounded-md border px-2.5 text-xs transition-colors', s.huddleBudget === n ? 'border-primary bg-primary/10 text-primary' : 'hover:bg-accent')} aria-pressed={s.huddleBudget === n} onClick={() => void updateSettings({ huddleBudget: n })}>
              {tokens(n)}
            </button>
          ))}
        </div>
      </section>
      <section>
        <h4 class="text-[13px] font-medium">Context window</h4>
        <p class="mt-0.5 text-xs text-muted-foreground">When a chat gets long, {personaName()} sums up the older messages to make room. Leave this on automatic unless a model reports the wrong size (minimum 16,000).</p>
        <div class="mt-3 rounded-lg border bg-card p-3.5">
          {model ? (
            <>
              <div class="mb-2.5 text-xs text-muted-foreground">
                For <span class="font-mono text-foreground">{model.split(':').slice(1).join(':')}</span>
              </div>
              <div class="flex flex-wrap items-center gap-1.5">
                <button class={cn('h-7 rounded-md border px-2.5 text-xs transition-colors', !cur ? 'border-primary bg-primary/10 text-primary' : 'hover:bg-accent')} aria-pressed={!cur} onClick={() => set(0)}>
                  {detectedCtx ? `Automatic (${tokens(detectedCtx)})` : 'Automatic'}
                </button>
                {PRESETS.map((n) => (
                  <button key={n} class={cn('h-7 rounded-md border px-2.5 text-xs transition-colors', cur === n ? 'border-primary bg-primary/10 text-primary' : 'hover:bg-accent')} aria-pressed={cur === n} onClick={() => set(n)}>
                    {tokens(n)}
                  </button>
                ))}
                <Input class='ml-1 h-7 w-28 text-xs' inputMode="numeric" placeholder="Custom" aria-label="Custom token limit" value={PRESETS.includes(cur) ? '' : v} onInput={(e) => setV((e.target as HTMLInputElement).value)} onBlur={() => v && set(Number(v.replace(/[^\d]/g, '')) || 0)} onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()} />
              </div>
            </>
          ) : (
            <div class="text-xs text-muted-foreground">Choose a model first.</div>
          )}
        </div>
      </section>
    </div>
  )
}
