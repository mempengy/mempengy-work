import { Cpu } from 'lucide-react';
import type { HelperRole } from '@mempengy/shared/ipc';
import { settingsTab } from '@/state';
import { useSettingsScope } from '../../state/settings-scope';
import { Button } from '../ui/button';
import { Badge } from '../ui/badge';
import { ModelSelect } from '../ModelSelect';
import { tokens } from './advanced';
import { copy } from '@mempengy/themes/active';
import { formatModelRef, modelLabel } from '@mempengy/shared/model-ref';

const HELPERS: { role: HelperRole; label: string; set: string; empty: string }[] = [
  { role: 'explore', label: copy.settings.models.explore.title, set: copy.settings.models.explore.detail, empty: copy.settings.models.explore.fallback },
  { role: 'research', label: copy.settings.models.research.title, set: copy.settings.models.research.detail, empty: copy.settings.models.research.fallback },
  { role: 'quick', label: copy.settings.models.quick.title, set: copy.settings.models.quick.detail, empty: copy.settings.models.quick.fallback }
];

export function Models() {
  const current = useSettingsScope().settings.value!;
  // The list comes from the providers: Mempengy refreshes it on every load, and the user never adds or removes a model.
  const groups = [
    ...current.providers
      .filter(
        (provider) => current.keys[provider.id] || current.authStatus[provider.id]?.connected || (provider.auth.length === 1 && provider.auth[0].kind === 'url')
      )
      .map((provider) => ({ id: provider.id, label: provider.label })),
    ...current.customProviders.map((provider) => ({ id: provider.id, label: provider.name }))
  ];
  if (!current.models.length) {
    return (
      <div className="flex flex-col items-center gap-3 rounded-lg border border-dashed px-6 py-12 text-center">
        <Cpu size={22} className="text-muted-foreground" />
        <div>
          <div className="text-[13px] font-medium">{copy.settings.models.none}</div>
          <div className="mt-0.5 text-xs text-muted-foreground">{copy.settings.models.noneDetail}</div>
        </div>
        <Button size="sm" variant="outline" onClick={() => (settingsTab.value = 'providers')}>
          {copy.settings.models.goProviders}
        </Button>
      </div>
    );
  }

  return (
    <div className="grid gap-5">
      <section>
        <h4 className="mb-1.5 px-1 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">{copy.settings.models.default}</h4>
        <ModelSelect variant="field" />
        <p className="mt-1.5 px-1 text-xs text-muted-foreground">{copy.settings.models.defaultDetail}</p>
      </section>
      <section>
        <h4 className="mb-1.5 px-1 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">{copy.settings.models.helpers}</h4>
        <div className="grid gap-3">
          {HELPERS.map((helper) => (
            <div key={helper.role}>
              <div className="mb-1 px-1 text-xs font-medium">{helper.label}</div>
              <ModelSelect variant="field" helper={helper.role} />
              <p className="mt-1 px-1 text-xs text-muted-foreground">{current.helperModels[helper.role] ? helper.set : helper.empty}</p>
            </div>
          ))}
        </div>
        <p className="mt-2 px-1 text-xs text-muted-foreground">{copy.settings.models.helpersDetail}</p>
      </section>
      <section>
        <h4 className="mb-1.5 px-1 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">{copy.settings.models.all}</h4>
        <div className="grid gap-3">
          {groups.map((group) => {
            const ms = current.models.filter((models) => models.provider === group.id);
            if (!ms.length) {
              return null;
            }

            return (
              <div key={group.id}>
                <h5 className="mb-1 px-1 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">{group.label}</h5>
                <div className="divide-y overflow-hidden rounded-lg border bg-card">
                  {ms.map((model) => {
                    const active = formatModelRef(model) === current.activeModel;

                    return (
                      <div key={formatModelRef(model)} className="flex items-center gap-2 pr-2">
                        <div className="min-w-0 flex-1 truncate px-3.5 py-2.5 text-xs">{modelLabel(current.models, formatModelRef(model))}</div>
                        {model.contextWindow && <span className="shrink-0 text-[11px] tabular-nums text-muted-foreground">{tokens(model.contextWindow)}</span>}
                        {active && <Badge variant="primary">{copy.settings.models.defaultOption}</Badge>}
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })}
          <p className="px-1 text-xs text-muted-foreground">{copy.settings.models.refreshNote}</p>
        </div>
      </section>
    </div>
  );
}
