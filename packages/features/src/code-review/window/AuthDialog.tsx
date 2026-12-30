import { currentPlace, GitAuthModal } from '@mempengy/feature-api/renderer';
import { refreshConfig, reviewConfig } from './state';
import { forgetAsyncLists } from './useAsyncList';

export interface AuthDialogProps {
  mode: null | { kind: 'github' } | { kind: 'gitlab'; serverId?: string; isAddingServer?: boolean };
  onClose: () => void;
}

/** Thin wrapper around Core's shared `GitAuthModal` so Code Review and Cloud Code share one credential store and sign-in flow. */
export function AuthDialog({ mode, onClose }: AuthDialogProps) {
  const config = reviewConfig.value;
  const existingServer = mode?.kind === 'gitlab' && mode.serverId ? config?.gitlabServers.find((server) => server.id === mode.serverId) : undefined;
  const initialHost =
    mode?.kind === 'gitlab'
      ? mode.isAddingServer
        ? ''
        : existingServer?.baseUrl?.replace(/^https?:\/\//i, '').replace(/\/.*$/, '') || 'gitlab.com'
      : 'github.com';

  return (
    <GitAuthModal
      open={Boolean(mode)}
      onOpenChange={(open) => {
        if (!open) {
          onClose();
        }
      }}
      placeId={currentPlace.value}
      initialKind={mode?.kind === 'gitlab' ? 'gitlab' : 'github'}
      initialHost={initialHost}
      isProviderLocked
      gitlabRedirectUri={config?.gitlabRedirectUri}
      onConnected={() => {
        forgetAsyncLists();
        void refreshConfig();
        onClose();
      }}
    />
  );
}
