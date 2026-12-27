import { FlaskConical } from 'lucide-preact';
import { experimentalFeatures } from '@/contrib-host/registry';
import { chatSlots } from '../../chat-slots';
import { Switch } from '../ui/switch';
import { useSettingsScope } from '../../state/settings-scope';
import { capabilitiesForPlace } from '../../state/library';
import { copy } from '../../../../themes/active';

/** Switches for features that are still taking shape. Each one that is on gets its own page under Experimental. */
export function Features() {
  const { placeId, personaName } = useSettingsScope();
  const items = [
    ...(chatSlots.experimental
      ? [
          {
            id: 'chat-feature',
            icon: chatSlots.experimental.icon,
            title: chatSlots.experimental.title,
            body: chatSlots.experimental.body,
            enabled: chatSlots.experimental.isEnabled(placeId),
            setEnabled: (isOn: boolean) => chatSlots.experimental?.setEnabled(isOn, placeId)
          }
        ]
      : []),
    ...experimentalFeatures(capabilitiesForPlace(placeId)).map((feature) => ({
      id: `contrib:${feature.id}`,
      icon: feature.icon,
      title: feature.title,
      body: feature.body,
      enabled: feature.enabled(placeId),
      setEnabled: (isOn: boolean) => void feature.setEnabled(isOn, placeId)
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
