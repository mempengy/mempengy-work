import { Cloud, LogOut, Plus, RefreshCw } from 'lucide-react';
import { useState } from 'react';
import { api } from '@/api';
import { cloudBridgeOptions } from '@/contrib-host/registry';
import { renderSurface } from '@/surface';
import { notice } from '@/state';
import { cloudCondition, places } from '../../state/library';
import type { Place } from '@mempengy/shared/places';
import { copy } from '@mempengy/themes/active';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { Modal } from '../ui/dialog';
import { Switch } from '../ui/switch';
import { ConnectCloudDialog } from '../sidebar/PlacePicker';
import { reconnectCloud } from '../sidebar/reconnect-cloud';
import { Card } from './shared';

function formatCloudHost(rawUrl: string): string {
  try {
    return new URL(rawUrl).host;
  } catch {
    return rawUrl.replace(/^https?:\/\//i, '').replace(/\/+$/, '');
  }
}

const BADGE_VARIANT = { online: 'success', offline: 'danger', 'sign-in-required': 'warning', checking: 'muted' } as const;
const CONDITION_LABEL = {
  online: copy.sidebar.footer.connected,
  offline: copy.sidebar.footer.offline,
  'sign-in-required': copy.sidebar.footer.signInRequired,
  checking: copy.sidebar.footer.checking
} as const;

/** Manages remote cloud connections inside Settings → Clouds. */
export function CloudsSettings() {
  const [connecting, setConnecting] = useState(false);
  const [disconnectTarget, setDisconnectTarget] = useState<Place | null>(null);
  const [isDisconnecting, setIsDisconnecting] = useState(false);
  const hosts = places.value;
  const words = copy.sidebar.footer;
  const bridgeOptions = renderSurface() === 'electron' ? cloudBridgeOptions() : [];

  const toggleBridgeCapability = async (place: Place, capability: string, isEnabled: boolean) => {
    const current = place.bridgeCapabilities ?? [];
    const next = isEnabled ? [...new Set([...current, capability])] : current.filter((item) => item !== capability);
    try {
      await api.places.setBridgeCapabilities(place.id, next);
    } catch (error) {
      notice.value = error instanceof Error ? error.message : String(error);
    }
  };

  const confirmRemove = async () => {
    if (!disconnectTarget || isDisconnecting) {
      return;
    }

    setIsDisconnecting(true);
    try {
      await api.places.remove(disconnectTarget.id);
      setDisconnectTarget(null);
    } catch {
      notice.value = words.cloudDisconnectFailed;
    } finally {
      setIsDisconnecting(false);
    }
  };

  return (
    <div className="grid min-w-0 gap-4">
      {hosts.length === 0 ? (
        <div className="flex flex-col items-center gap-3 rounded-xl border bg-card px-6 py-10 text-center">
          <div className="grid size-11 place-items-center rounded-xl border bg-sidebar text-primary">
            <Cloud size={20} />
          </div>
          <div className="space-y-1">
            <div className="text-sm font-medium">{words.connectedClouds}</div>
            <p className="max-w-sm text-xs text-muted-foreground">{words.cloudsBlurb}</p>
          </div>
          <Button size="sm" onClick={() => setConnecting(true)}>
            <Plus size={14} />
            {words.addCloud}
          </Button>
        </div>
      ) : (
        <>
          <div className="flex items-center justify-between gap-2">
            <h4 className="px-1 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">{words.connectedClouds}</h4>
            <Button size="sm" variant="outline" onClick={() => setConnecting(true)}>
              <Plus size={14} />
              {words.addCloud}
            </Button>
          </div>
          <div className="grid min-w-0 gap-2">
            {hosts.map((place) => {
              const condition = cloudCondition(place.id);
              const isExpired = condition === 'sign-in-required';
              const isOffline = condition === 'offline';
              const canBridge = bridgeOptions.length > 0 && place.capabilities.includes('clientBridge');

              return (
                <Card
                  key={place.id}
                  avatar={<Cloud size={15} />}
                  title={
                    <span className="flex items-center gap-2">
                      <span className="truncate">{place.name}</span>
                      <Badge variant={BADGE_VARIANT[condition]}>{CONDITION_LABEL[condition]}</Badge>
                    </span>
                  }
                  on={condition === 'online'}
                  isFaulty={isOffline}
                  status={<span className="truncate">{[place.displayName, formatCloudHost(place.url)].filter(Boolean).join(' · ')}</span>}
                  actions={
                    isExpired ? (
                      <Button size="sm" onClick={() => void reconnectCloud(place)}>
                        <RefreshCw size={13} />
                        {words.reconnect}
                      </Button>
                    ) : (
                      <Button
                        size="sm"
                        variant="ghost"
                        className="text-muted-foreground hover:bg-danger/10 hover:text-danger"
                        onClick={() => setDisconnectTarget(place)}
                      >
                        <LogOut size={13} />
                        {words.disconnectCloudConfirm}
                      </Button>
                    )
                  }
                >
                  {canBridge && (
                    <div className="divide-y border-t pt-1">
                      {bridgeOptions.map((option) => {
                        const isOn = (place.bridgeCapabilities ?? []).includes(option.capability);

                        return (
                          <div key={option.capability} className="flex items-center justify-between gap-3 py-2">
                            <div className="min-w-0">
                              <div className="text-xs font-medium">{option.label}</div>
                              <div className="text-[11px] text-muted-foreground">{option.description}</div>
                            </div>
                            <Switch
                              on={isOn}
                              label={`${option.label} (${place.name})`}
                              onChange={(next) => void toggleBridgeCapability(place, option.capability, next)}
                            />
                          </div>
                        );
                      })}
                    </div>
                  )}
                </Card>
              );
            })}
          </div>
        </>
      )}
      <ConnectCloudDialog open={connecting} setOpen={setConnecting} />
      <Modal
        open={!!disconnectTarget}
        onOpenChange={(isOpen) => {
          if (!isOpen) {
            setDisconnectTarget(null);
          }
        }}
        title={disconnectTarget ? words.disconnectConfirmTitle(disconnectTarget.name) : ''}
        description={words.disconnectConfirmDetail}
        footer={
          <div className="ml-auto flex items-center gap-2">
            <Button type="button" variant="ghost" onClick={() => setDisconnectTarget(null)}>
              {copy.common.cancel}
            </Button>
            <Button type="button" variant="danger" disabled={isDisconnecting} onClick={() => void confirmRemove()}>
              {words.disconnectCloud}
            </Button>
          </div>
        }
      >
        <></>
      </Modal>
    </div>
  );
}
