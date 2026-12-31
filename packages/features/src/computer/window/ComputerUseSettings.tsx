import { useEffect, useState } from 'react';
import { COMPUTER_MODES, type ComputerMode, type ComputerPermission, type ComputerStatus } from '@mempengy/shared/features/computer/common/rules';
import { api, Dot, notice, personaName, places, useSettingsScope } from '@mempengy/feature-api/renderer';
import { computerClient } from './state';
import { Button } from '@mempengy/ui/components/ui/button';
import { Select } from '@mempengy/ui/components/ui/select';
import { Switch } from '@mempengy/ui/components/ui/switch';

import { copy as computerCopy } from '@mempengy/shared/features/computer/copy';

const PERMISSIONS: { id: ComputerPermission; label: string; why: string }[] = [
  { id: 'accessibility', label: computerCopy.settings.accessibility, why: computerCopy.settings.accessibilityDetail },
  { id: 'screen', label: computerCopy.settings.screen, why: computerCopy.settings.screenDetail }
];

export function ComputerUseSettings() {
  const [mode, setMode] = useState<ComputerMode>('ask');
  const [status, setStatus] = useState<ComputerStatus | null>(null);
  const { placeId } = useSettingsScope();
  const activeCloud = placeId ? places.value.find((candidate) => candidate.id === placeId) : undefined;
  const isCloudBridgeSupported = Boolean(activeCloud?.capabilities.includes('clientBridge'));
  const isCloudEnabled = Boolean(activeCloud?.bridgeCapabilities?.includes('computer'));

  useEffect(() => void computerClient.mode().then(setMode), []);
  useEffect(() => {
    // The permissions are switched on in System Settings, so look again whenever the user comes back.
    const refresh = () => void computerClient.status().then(setStatus);
    refresh();
    window.addEventListener('focus', refresh);

    return () => window.removeEventListener('focus', refresh);
  }, []);
  const supported = status?.supported !== false;

  const toggleCloudBridge = async (isEnabled: boolean) => {
    if (!activeCloud) {
      return;
    }

    const current = activeCloud.bridgeCapabilities ?? [];
    const next = isEnabled ? [...new Set([...current, 'computer'])] : current.filter((capability) => capability !== 'computer');
    try {
      await api.places.setBridgeCapabilities(activeCloud.id, next);
    } catch (error) {
      notice.value = error instanceof Error ? error.message : String(error);
    }
  };

  return (
    <div className="space-y-6">
      {activeCloud && isCloudBridgeSupported && supported && (
        <section>
          <div className="flex items-center gap-3 rounded-lg border bg-card px-3.5 py-3">
            <div className="min-w-0 flex-1">
              <div className="text-[13px] font-medium">{computerCopy.cloudBridge.enableForCloud(activeCloud.name)}</div>
              <div className="text-xs text-muted-foreground">{computerCopy.cloudBridge.description}</div>
            </div>
            <Switch on={isCloudEnabled} label={computerCopy.cloudBridge.enableForCloud(activeCloud.name)} onChange={(next) => void toggleCloudBridge(next)} />
          </div>
        </section>
      )}
      <section>
        <div className="flex items-center gap-3 rounded-lg border bg-card px-3.5 py-3">
          <div className="min-w-0 flex-1">
            <div className="text-[13px] font-medium">{computerCopy.settings.enable}</div>
            <div className="text-xs text-muted-foreground">{supported ? computerCopy.settings.detail(personaName()) : computerCopy.settings.macOnly}</div>
          </div>
          <Select
            className="w-40"
            aria-label={computerCopy.settings.enable}
            value={mode}
            onChange={(e) => void computerClient.setMode((e.currentTarget as HTMLSelectElement).value as ComputerMode).then(setMode)}
            disabled={!supported}
          >
            {COMPUTER_MODES.map((mode) => (
              <option key={mode} value={mode}>
                {computerCopy.settings.modes[mode]}
              </option>
            ))}
          </Select>
        </div>
      </section>
      {supported && (
        <section>
          <h4 className="text-[13px] font-medium">{computerCopy.settings.permissions}</h4>
          <p className="mt-0.5 text-xs text-muted-foreground">{computerCopy.settings.permissionsHint}</p>
          <div className="mt-3 divide-y rounded-lg border bg-card">
            {PERMISSIONS.map((permission) => (
              <div key={permission.id} className="flex items-center gap-3 px-3.5 py-3">
                <Dot on={!!status?.[permission.id]} />
                <div className="min-w-0 flex-1">
                  <div className="text-[13px] font-medium">{permission.label}</div>
                  <div className="text-xs text-muted-foreground">{status?.[permission.id] ? computerCopy.settings.allowed : permission.why}</div>
                </div>
                {!status?.[permission.id] && (
                  <Button size="sm" variant="outline" onClick={() => void computerClient.openPermission(permission.id).then(setStatus)}>
                    {computerCopy.settings.openSystem}
                  </Button>
                )}
              </div>
            ))}
          </div>
        </section>
      )}
      <section>
        <h4 className="text-[13px] font-medium">{computerCopy.settings.rules}</h4>
        <ul className="mt-1.5 list-disc space-y-1 pl-4 text-xs text-muted-foreground">
          <li>{computerCopy.settings.ruleAsk}</li>
          <li>{computerCopy.settings.ruleHighRisk}</li>
          <li>{computerCopy.settings.ruleStop}</li>
          <li>{computerCopy.settings.ruleImages}</li>
        </ul>
      </section>
    </div>
  );
}
