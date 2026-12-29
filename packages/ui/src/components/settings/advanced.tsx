import { useEffect, useState } from 'preact/hooks';
import { hasRepositoryProjects } from '../../state/project-source';
import { useSettingsScope } from '../../state/settings-scope';
import { cn } from '@/lib/utils';
import { renderSurface } from '@/surface';
import { Input } from '../ui/input';
import { Switch } from '../ui/switch';
import { CommandLineSection } from './command-line';
import { ComputersSection } from './computers';
import { GitCredentialsSection } from './git-credentials';
import { copy } from '@mempengy/themes/active';
import { findModel, modelLabel } from '@mempengy/shared/model-ref';

export const PRESETS = [32_000, 128_000, 200_000, 1_000_000];

export const tokens = (count: number) => (count >= 1_000_000 ? `${+(count / 1_000_000).toFixed(1)}M` : `${Math.round(count / 1000)}k`);

function SandboxSection() {
  const { settings, updateSettings } = useSettingsScope();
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
  const { api, settings, applySettings, personaName } = useSettingsScope();
  const current = settings.value!;
  const model = current.activeModel;
  const modelEntry = findModel(current.models, model);
  const detectedCtx = modelEntry?.contextWindow;
  const cur = current.contextLimits[model] ?? 0;
  const [draft, setDraft] = useState('');
  useEffect(() => setDraft(cur ? String(cur) : ''), [model, cur]);
  const set = (limit: number) => void applySettings(api.settings.setContextLimit(model, limit));

  return (
    <section>
      <h4 class="text-[13px] font-medium">{copy.settings.advanced.context.title}</h4>
      <p class="mt-0.5 text-xs text-muted-foreground">{copy.settings.advanced.context.detail(personaName())}</p>
      <div class="mt-3 rounded-lg border bg-card p-3.5">
        {model ? (
          <>
            <div class="mb-2.5 text-xs text-muted-foreground">
              {copy.settings.advanced.context.for}
              <span class="text-foreground">{modelLabel(current.models, model)}</span>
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
  const { placeId } = useSettingsScope();

  return (
    <div class="space-y-6">
      <SandboxSection />
      <ContextSection />
      {!placeId && <GitCredentialsSection />}
      {renderSurface() !== 'web' && !placeId && <CommandLineSection />}
      {renderSurface() === 'web' && !placeId && !hasRepositoryProjects(null) && <ComputersSection />}
    </div>
  );
}
