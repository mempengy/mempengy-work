import { useEffect, useState } from 'preact/hooks';
import { COMPUTER_MODES, type ComputerMode, type ComputerPermission, type ComputerStatus } from '../common/rules';
import { personaName } from '../../../src/renderer/src/state';
import { computerClient } from './state';
import { Button } from '../../../src/renderer/src/components/ui/button';
import { Select } from '../../../src/renderer/src/components/ui/select';
import { Dot } from '../../../src/renderer/src/components/settings/shared';
import { copy } from '../../../src/themes/active';

const PERMISSIONS: { id: ComputerPermission; label: string; why: string }[] = [
  { id: 'accessibility', label: copy.settings.computer.accessibility, why: copy.settings.computer.accessibilityDetail },
  { id: 'screen', label: copy.settings.computer.screen, why: copy.settings.computer.screenDetail }
];

export function ComputerUseSettings() {
  const [mode, setMode] = useState<ComputerMode>('ask');
  const [status, setStatus] = useState<ComputerStatus | null>(null);
  useEffect(() => void computerClient.mode().then(setMode), []);
  useEffect(() => {
    // The permissions are switched on in System Settings, so look again whenever the user comes back.
    const refresh = () => void computerClient.status().then(setStatus);
    refresh();
    window.addEventListener('focus', refresh);

    return () => window.removeEventListener('focus', refresh);
  }, []);
  const supported = status?.supported !== false;

  return (
    <div class="space-y-6">
      <section>
        <div class="flex items-center gap-3 rounded-lg border bg-card px-3.5 py-3">
          <div class="min-w-0 flex-1">
            <div class="text-[13px] font-medium">{copy.settings.computer.enable}</div>
            <div class="text-xs text-muted-foreground">{supported ? copy.settings.computer.detail(personaName()) : copy.settings.computer.macOnly}</div>
          </div>
          <Select
            class="w-40"
            aria-label={copy.settings.computer.enable}
            value={mode}
            onChange={(e) => void computerClient.setMode((e.currentTarget as HTMLSelectElement).value as ComputerMode).then(setMode)}
            disabled={!supported}
          >
            {COMPUTER_MODES.map((mode) => (
              <option key={mode} value={mode}>
                {copy.settings.computer.modes[mode]}
              </option>
            ))}
          </Select>
        </div>
      </section>
      {supported && (
        <section>
          <h4 class="text-[13px] font-medium">{copy.settings.computer.permissions}</h4>
          <p class="mt-0.5 text-xs text-muted-foreground">{copy.settings.computer.permissionsHint}</p>
          <div class="mt-3 divide-y rounded-lg border bg-card">
            {PERMISSIONS.map((permission) => (
              <div key={permission.id} class="flex items-center gap-3 px-3.5 py-3">
                <Dot on={!!status?.[permission.id]} />
                <div class="min-w-0 flex-1">
                  <div class="text-[13px] font-medium">{permission.label}</div>
                  <div class="text-xs text-muted-foreground">{status?.[permission.id] ? copy.settings.computer.allowed : permission.why}</div>
                </div>
                {!status?.[permission.id] && (
                  <Button size="sm" variant="outline" onClick={() => void computerClient.openPermission(permission.id).then(setStatus)}>
                    {copy.settings.computer.openSystem}
                  </Button>
                )}
              </div>
            ))}
          </div>
        </section>
      )}
      <section>
        <h4 class="text-[13px] font-medium">{copy.settings.computer.rules}</h4>
        <ul class="mt-1.5 list-disc space-y-1 pl-4 text-xs text-muted-foreground">
          <li>{copy.settings.computer.ruleAsk}</li>
          <li>{copy.settings.computer.ruleHighRisk}</li>
          <li>{copy.settings.computer.ruleStop}</li>
          <li>{copy.settings.computer.ruleImages}</li>
        </ul>
      </section>
    </div>
  );
}
