import { FlaskConical, Users } from 'lucide-preact';
import { experimentalFeatures } from '@/contrib-host/registry';
import { settings, updateSettings } from '@/state';
import { Switch } from '../ui/switch';
import { personaName } from '../../state';
import { copy } from '../../../../themes/active';

const FEATURES = [
  { key: 'huddleEnabled', icon: Users, title: copy.settings.features.huddle, body: (name: string) => copy.settings.features.huddleDetail(name) }
] as const;

/** Switches for features that are still taking shape. Each one that is on gets its own page under Experimental. */
export function Features() {
  const current = settings.value!;
  const items = [
    ...FEATURES.map((feature) => ({
      id: feature.key,
      icon: feature.icon,
      title: feature.title,
      body: feature.body,
      enabled: current[feature.key],
      setEnabled: (isOn: boolean) => void updateSettings({ [feature.key]: isOn })
    })),
    ...experimentalFeatures().map((feature) => ({
      id: `contrib:${feature.id}`,
      icon: feature.icon,
      title: feature.title,
      body: feature.body,
      enabled: feature.enabled(),
      setEnabled: (isOn: boolean) => void feature.setEnabled(isOn)
    }))
  ];

  return (
    <div class="space-y-4">
      <div class="flex items-start gap-2.5 rounded-lg bg-muted/60 px-3.5 py-3 text-xs leading-relaxed text-muted-foreground">
        <FlaskConical size={14} class="mt-0.5 shrink-0 text-primary" />
        <span>{copy.settings.features.warning}</span>
      </div>
      <div class="divide-y rounded-xl border bg-card">
        {items.map((feature) => (
          <div key={feature.id} class="flex items-center gap-3.5 px-4 py-3.5">
            <div class="grid size-9 shrink-0 place-items-center rounded-lg bg-primary/10 text-primary">
              <feature.icon size={17} />
            </div>
            <div class="min-w-0 flex-1">
              <div class="flex items-center gap-2 text-[13px] font-medium">
                {feature.title}
                <span class="rounded-full bg-muted px-1.5 py-px text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
                  {copy.settings.tabs.groups.experimental}
                </span>
              </div>
              <div class="mt-0.5 text-xs leading-relaxed text-muted-foreground">{feature.body(personaName())}</div>
            </div>
            <Switch on={feature.enabled} onChange={feature.setEnabled} label={copy.settings.features.enable(feature.title)} />
          </div>
        ))}
      </div>
    </div>
  );
}
