import { useEffect, useState } from 'preact/hooks';
import { SEARCH_PROVIDERS, type SearchProviderId } from '../../../../shared/ipc';
import { notice, settings, updateSettings, personaName } from '@/state';
import { cn } from '@/lib/utils';
import { Button } from '../ui/button';
import { api } from '@/api';
import { Input } from '../ui/input';
import { Switch } from '../ui/switch';
import { Dot } from './shared';
import { CommandLineSection } from './command-line';
import { errorMessage } from '../../../../shared/errors';
import { copy } from '../../../../themes/active';
import { findModel, parseModelRef } from '../../../../shared/model-ref';

export const PRESETS = [32_000, 128_000, 200_000, 1_000_000];

export const tokens = (count: number) => (count >= 1_000_000 ? `${+(count / 1_000_000).toFixed(1)}M` : `${Math.round(count / 1000)}k`);

interface SearchKeyFieldsProps {
  provider: (typeof SEARCH_PROVIDERS)[number];
  isSaved: boolean;
  draft: string;
  onDraft: (draft: string) => void;
  isBusy: boolean;
  onSave: () => void;
  onClear: () => void;
}

function SearchKeyFields({ provider, isSaved, draft, onDraft, isBusy, onSave, onClear }: SearchKeyFieldsProps) {
  return (
    <div class="space-y-2">
      <div class="flex items-center gap-2 text-xs text-muted-foreground">
        <Dot on={isSaved} />
        <span>{isSaved ? copy.settings.advanced.search.keySaved : copy.settings.advanced.search.noKey}</span>
        {isSaved && (
          <Button size="sm" variant="ghost" class="ml-auto h-6 px-2 text-xs" onClick={onClear}>
            {copy.settings.advanced.search.removeKey}
          </Button>
        )}
      </div>
      <div class="flex gap-2">
        <Input
          class="h-8 text-xs"
          type="password"
          autocomplete="off"
          spellcheck={false}
          placeholder={copy.settings.advanced.search.keyHint(provider.hint)}
          value={draft}
          onInput={(e) => onDraft((e.target as HTMLInputElement).value)}
          onKeyDown={(e) => e.key === 'Enter' && onSave()}
        />
        <Button size="sm" disabled={!draft.trim() || isBusy} onClick={onSave}>
          {isSaved ? copy.settings.advanced.search.replace : copy.common.save}
        </Button>
      </div>
    </div>
  );
}

function SearchUrlFields({ hint, draft, onDraft, onSave }: { hint: string; draft: string; onDraft: (draft: string) => void; onSave: () => void }) {
  return (
    <div class="flex gap-2">
      <Input
        class="h-8 text-xs"
        type="url"
        spellcheck={false}
        placeholder={hint}
        value={draft}
        onInput={(e) => onDraft((e.target as HTMLInputElement).value)}
        onBlur={onSave}
        onKeyDown={(e) => e.key === 'Enter' && onSave()}
      />
      <Button size="sm" variant="outline" onClick={onSave}>
        {copy.settings.advanced.search.saveUrl}
      </Button>
    </div>
  );
}

export function WebSearchSettings() {
  const current = settings.value!;
  const cur = SEARCH_PROVIDERS.find((chosen) => chosen.id === current.search.provider) ?? SEARCH_PROVIDERS[0];
  const [keyDraft, setKeyDraft] = useState('');
  const [urlDraft, setUrlDraft] = useState(current.search.searxngUrl);
  const [busy, setBusy] = useState(false);
  useEffect(() => setUrlDraft(current.search.searxngUrl), [current.search.searxngUrl]);
  const select = (provider: SearchProviderId) => void api.settings.setSearch({ provider }).then((next) => (settings.value = next));
  const saveKey = async () => {
    if (!keyDraft.trim() || busy) {
      return;
    }

    setBusy(true);
    try {
      settings.value = await api.settings.setSearchKey(cur.id, keyDraft);
      setKeyDraft('');
      notice.value = null;
    } catch (e) {
      notice.value = errorMessage(e);
    } finally {
      setBusy(false);
    }
  };

  const clearKey = async () => {
    settings.value = await api.settings.clearSearchKey(cur.id);
  };

  const saveUrl = async () => {
    settings.value = await api.settings.setSearch({ searxngUrl: urlDraft });
  };

  return (
    <section>
      <h4 class="text-[13px] font-medium">{copy.settings.advanced.search.title}</h4>
      <p class="mt-0.5 text-xs text-muted-foreground">{copy.settings.advanced.search.detail(personaName())}</p>
      <div class="mt-3 space-y-3 rounded-lg border bg-card p-3.5">
        <div class="flex flex-wrap gap-1.5">
          {SEARCH_PROVIDERS.map((provider) => (
            <button
              key={provider.id}
              class={cn(
                'h-7 rounded-md border px-2.5 text-xs transition-colors',
                cur.id === provider.id ? 'border-primary bg-primary/10 text-primary' : 'hover:bg-accent'
              )}
              aria-pressed={cur.id === provider.id}
              onClick={() => select(provider.id)}
            >
              {provider.label}
            </button>
          ))}
        </div>
        <p class="text-xs text-muted-foreground">{cur.docs}</p>
        {cur.needsKey && (
          <SearchKeyFields
            provider={cur}
            isSaved={!!current.search.keys[cur.id]}
            draft={keyDraft}
            onDraft={setKeyDraft}
            isBusy={busy}
            onSave={() => void saveKey()}
            onClear={() => void clearKey()}
          />
        )}
        {cur.needsUrl && <SearchUrlFields hint={cur.hint} draft={urlDraft} onDraft={setUrlDraft} onSave={() => void saveUrl()} />}
      </div>
    </section>
  );
}

function SandboxSection() {
  const current = settings.value!;
  const setSandbox = (patch: Partial<typeof current.sandbox>) => void updateSettings({ sandbox: { ...current.sandbox, ...patch } });

  return (
    <section>
      <h4 class="text-[13px] font-medium">{copy.settings.advanced.sandbox.title}</h4>
      <p class="mt-0.5 text-xs text-muted-foreground">{copy.settings.advanced.sandbox.detail(current.sandboxAvailable)}</p>
      <div class="mt-3 divide-y rounded-lg border bg-card">
        <div class="flex items-center gap-3 px-3.5 py-3">
          <div class="min-w-0 flex-1">
            <div class="text-[13px] font-medium">{copy.settings.advanced.sandbox.enable}</div>
            <div class="text-xs text-muted-foreground">
              {current.sandboxAvailable ? copy.settings.advanced.sandbox.limited : copy.settings.advanced.sandbox.noEngine}
            </div>
          </div>
          <Switch on={current.sandbox.enabled} onChange={(enabled) => setSandbox({ enabled })} label={copy.settings.advanced.sandbox.enable} />
        </div>
        <div class="flex items-center gap-3 px-3.5 py-3">
          <div class="min-w-0 flex-1">
            <div class={cn('text-[13px] font-medium', !current.sandbox.enabled && 'text-muted-foreground')}>{copy.settings.advanced.network.title}</div>
            <div class="text-xs text-muted-foreground">{copy.settings.advanced.network.detail}</div>
          </div>
          <Switch
            on={current.sandbox.network}
            onChange={(network) => setSandbox({ network })}
            label={copy.settings.advanced.network.title}
            disabled={!current.sandbox.enabled}
          />
        </div>
        <div class="flex items-center gap-3 px-3.5 py-3">
          <div class="min-w-0 flex-1">
            <div class={cn('text-[13px] font-medium', (!current.sandbox.enabled || current.sandbox.network) && 'text-muted-foreground')}>
              {copy.settings.advanced.registries.title}
            </div>
            <div class="text-xs text-muted-foreground">
              {current.sandbox.network ? copy.settings.advanced.registries.notNeeded : copy.settings.advanced.registries.detail}
            </div>
          </div>
          <Switch
            on={current.sandbox.registries !== false}
            onChange={(registries) => setSandbox({ registries })}
            label={copy.settings.advanced.registries.title}
            disabled={!current.sandbox.enabled || current.sandbox.network}
          />
        </div>
      </div>
    </section>
  );
}

function ContextSection() {
  const current = settings.value!;
  const model = current.activeModel;
  const modelEntry = findModel(current.models, model);
  const detectedCtx = modelEntry?.contextWindow;
  const cur = current.contextLimits[model] ?? 0;
  const [draft, setDraft] = useState('');
  useEffect(() => setDraft(cur ? String(cur) : ''), [model, cur]);
  const set = (limit: number) => void api.settings.setContextLimit(model, limit).then((next) => (settings.value = next));

  return (
    <section>
      <h4 class="text-[13px] font-medium">{copy.settings.advanced.context.title}</h4>
      <p class="mt-0.5 text-xs text-muted-foreground">{copy.settings.advanced.context.detail(personaName())}</p>
      <div class="mt-3 rounded-lg border bg-card p-3.5">
        {model ? (
          <>
            <div class="mb-2.5 text-xs text-muted-foreground">
              {copy.settings.advanced.context.for}
              <span class="font-mono text-foreground">{parseModelRef(model).id}</span>
            </div>
            <div class="flex flex-wrap items-center gap-1.5">
              <button
                class={cn('h-7 rounded-md border px-2.5 text-xs transition-colors', !cur ? 'border-primary bg-primary/10 text-primary' : 'hover:bg-accent')}
                aria-pressed={!cur}
                onClick={() => set(0)}
              >
                {detectedCtx ? copy.settings.advanced.context.automaticDetected(tokens(detectedCtx)) : copy.settings.advanced.context.automatic}
              </button>
              {PRESETS.map((preset) => (
                <button
                  key={preset}
                  class={cn(
                    'h-7 rounded-md border px-2.5 text-xs transition-colors',
                    cur === preset ? 'border-primary bg-primary/10 text-primary' : 'hover:bg-accent'
                  )}
                  aria-pressed={cur === preset}
                  onClick={() => set(preset)}
                >
                  {tokens(preset)}
                </button>
              ))}
              <Input
                class="ml-1 h-7 w-28 text-xs"
                inputMode="numeric"
                placeholder={copy.settings.advanced.context.custom}
                aria-label={copy.settings.advanced.context.customLimit}
                value={PRESETS.includes(cur) ? '' : draft}
                onInput={(e) => setDraft((e.target as HTMLInputElement).value)}
                onBlur={() => draft && set(Number(draft.replace(/[^\d]/g, '')) || 0)}
                onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
              />
            </div>
          </>
        ) : (
          <div class="text-xs text-muted-foreground">{copy.settings.advanced.context.chooseModel}</div>
        )}
      </div>
    </section>
  );
}

export function Advanced() {
  return (
    <div class="space-y-6">
      <SandboxSection />
      <WebSearchSettings />
      <ContextSection />
      <CommandLineSection />
    </div>
  );
}
