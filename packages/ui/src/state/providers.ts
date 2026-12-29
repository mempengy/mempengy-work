/** Connecting to model providers, and what is left of their usage limits. */
import { renderSurface } from '../surface';
import { useMemo } from 'preact/hooks';
import { computed, signal } from '@preact/signals';
import type { Connected, ProviderAuthState, ProviderId, ProviderUsage } from '@mempengy/shared/ipc';
import { apiAtPlace, currentPlace } from '../api';
import { guarded, notice } from './notice';
import { createSettingsScope, useSettingsScope, type SettingsScope } from './settings-scope';

function createProviderState() {
  return {
    providerUsage: signal<Record<string, ProviderUsage>>({}),
    usageLoading: signal<Record<string, boolean>>({}),
    providerAuthStates: signal<Record<string, ProviderAuthState>>({})
  };
}

const states = new Map<string | null, ReturnType<typeof createProviderState>>();

function stateFor(placeId: string | null) {
  let state = states.get(placeId);
  if (!state) {
    state = createProviderState();
    states.set(placeId, state);
  }

  return state;
}

export const providerUsage = computed(() => stateFor(currentPlace.value).providerUsage.value);
export const usageLoading = computed(() => stateFor(currentPlace.value).usageLoading.value);
export const providerAuthStates = computed(() => stateFor(currentPlace.value).providerAuthStates.value);

/** Subscribe to live provider usage updates pushed from the main process. */
export function connectProviderUsage() {
  return window.pengy?.on('providers:usage', (usage) => {
    const { providerUsage } = stateFor(null);
    providerUsage.value = { ...providerUsage.value, [usage.providerId]: usage };
  });
}

/** Subscribe to live provider device-code OAuth state updates pushed from the main process. */
export function connectProviderAuthState() {
  return window.pengy?.on('providers:authState', (st) => {
    const { providerAuthStates } = stateFor(null);
    providerAuthStates.value = { ...providerAuthStates.value, [st.providerId]: st };
    if (st.status === 'authorized') {
      const scope = createSettingsScope(null, null);
      void scope.applySettings(scope.api.settings.get());
      void refreshProviderUsage(st.providerId, true, null);
    }
  });
}

/** Fetches usage limits for one provider (or all connected providers when omitted). */
export async function refreshProviderUsage(providerId?: string, force = false, placeId = currentPlace.peek()) {
  const { usageLoading, providerUsage } = stateFor(placeId);
  const key = providerId ?? '__all__';
  usageLoading.value = { ...usageLoading.value, [key]: true };
  try {
    const result = await apiAtPlace(placeId).providers.usage(providerId, force);
    providerUsage.value = { ...providerUsage.value, ...result };
  } catch {
    /* non-fatal: keep last known usage */
  } finally {
    usageLoading.value = { ...usageLoading.value, [key]: false };
  }
}

async function connected(scope: SettingsScope, pending: Promise<Connected>) {
  const connection = await guarded(pending);
  if (!connection) {
    return false;
  }

  await scope.saveSettings(Promise.resolve(connection.settings));
  if (connection.warning) {
    notice.value = connection.warning;
  }

  return true;
}

export function providerActions(scope: SettingsScope) {
  const { api, applySettings } = scope;
  const { providerAuthStates, providerUsage, usageLoading } = stateFor(scope.placeId);
  // Only then does the page it opens appear in front of the person. A server would open it on itself.
  const isHostOnThisComputer = renderSurface() !== 'web' && scope.placeId === null;

  async function startDeviceAuth(providerId: ProviderId) {
    const st = await guarded(api.providers.startDeviceAuth(providerId));
    if (st) {
      providerAuthStates.value = { ...providerAuthStates.value, [providerId]: st };
      if (st.status === 'pending' && isHostOnThisComputer) {
        void guarded(api.providers.openAuthUrl(providerId));
      }
    }

    return st;
  }

  async function cancelDeviceAuth(providerId: ProviderId) {
    await guarded(api.providers.cancelDeviceAuth(providerId));
    providerAuthStates.value = { ...providerAuthStates.value, [providerId]: { providerId, status: 'idle' } };
  }

  async function openProviderAuthUrl(providerId: ProviderId, address?: string) {
    if (isHostOnThisComputer) {
      await guarded(api.providers.openAuthUrl(providerId));
    } else if (address && /^https?:\/\//.test(address)) {
      window.open(address, '_blank', 'noopener,noreferrer');
    }
  }

  const saveKey = async (providerId: ProviderId, key: string) => {
    const result = await connected(scope, api.settings.setKey(providerId, key));
    if (result) {
      void refreshProviderUsage(providerId, true, scope.placeId);
    }

    return result;
  };

  async function connectOllama(url: string) {
    const result = await applySettings(api.settings.connectOllama(url));

    return !!result;
  }

  const clearKey = async (providerId: ProviderId) => {
    const result = await connected(scope, api.settings.clearKey(providerId));
    if (result) {
      const next = { ...providerUsage.value };
      delete next[providerId];
      providerUsage.value = next;
    }
  };

  const addCustomProvider = (name: string, baseUrl: string, key: string) => connected(scope, api.providers.addCustom(name, baseUrl, key));

  const removeCustomProvider = async (id: string) => void (await applySettings(api.providers.removeCustom(id)));

  return {
    providerAuthStates,
    providerUsage,
    usageLoading,
    startDeviceAuth,
    cancelDeviceAuth,
    openProviderAuthUrl,
    saveKey,
    clearKey,
    connectOllama,
    addCustomProvider,
    removeCustomProvider,
    refreshProviderUsage: (providerId?: string, force = false) => refreshProviderUsage(providerId, force, scope.placeId)
  };
}

export function useProviders() {
  const scope = useSettingsScope();

  return useMemo(() => providerActions(scope), [scope]);
}
