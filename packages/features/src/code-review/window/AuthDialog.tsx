import { currentPlace, GitAuthModal } from '@mempengy/feature-api/renderer';
import { refreshConfig, reviewConfig } from './state';
import { forgetAsyncLists } from './useAsyncList';

export interface AuthDialogProps {
  mode: null | { serverId?: string };
  onClose: () => void;
}

/** Thin wrapper around Core's shared `GitAuthModal` so Code Review and Cloud Code share one credential store and sign-in flow. */
export function AuthDialog({ mode, onClose }: AuthDialogProps) {
  const config = reviewConfig.value;
  const providerIds = config ? [...new Set(config.servers.map((entry) => entry.server.providerId))] : undefined;

  return (
    <GitAuthModal
      open={Boolean(mode)}
      onOpenChange={(open) => {
        if (!open) {
          onClose();
        }
      }}
      placeId={currentPlace.value}
      serverId={mode?.serverId}
      providerIds={providerIds?.length ? providerIds : undefined}
      onConnected={() => {
        forgetAsyncLists();
        void refreshConfig();
        onClose();
      }}
    />
  );
}
