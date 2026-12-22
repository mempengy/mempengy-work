/** Connecting to model providers, and what is left of their usage limits. */
import { signal } from '@preact/signals';
import type { Connected, ProviderAuthState, ProviderId, ProviderUsage } from '../../../shared/ipc';
import { api } from '../api';
import { guarded, notice } from './notice';
import { settings } from './settings';

export const providerUsage = signal<Record<string, ProviderUsage>>({});
export const usageLoading = signal<Record<string, boolean>>({});
export const providerAuthStates = signal<Record<string, ProviderAuthState>>({});

/** Subscribe to live provider usage updates pushed from the main process. */
export function connectProviderUsage() {
  return window.pengy?.on('providers:usage', (usage) => {
    providerUsage.value = { ...providerUsage.value, [usage.providerId]: usage };
  });
}

/** Subscribe to live provider device-code OAuth state updates pushed from the main process. */
export function connectProviderAuthState() {
  return window.pengy?.on('providers:authState', (st) => {
    providerAuthStates.value = { ...providerAuthStates.value, [st.providerId]: st };
    if (st.status === 'authorized') {
      void api.settings.get().then((next) => {
        settings.value = next;
      });
      void refreshProviderUsage(st.providerId, true);
    }
  });
}

export async function startDeviceAuth(providerId: ProviderId) {
  const st = await guarded(api.providers.startDeviceAuth(providerId));
  if (st) {
    providerAuthStates.value = { ...providerAuthStates.value, [providerId]: st };
    if (st.status === 'pending') {
      void guarded(api.providers.openAuthUrl(providerId));
    }
  }

  return st;
}

export async function cancelDeviceAuth(providerId: ProviderId) {
  await guarded(api.providers.cancelDeviceAuth(providerId));
  providerAuthStates.value = { ...providerAuthStates.value, [providerId]: { providerId, status: 'idle' } };
}

export async function openProviderAuthUrl(providerId: ProviderId) {
  await guarded(api.providers.openAuthUrl(providerId));
}

/** Fetches usage limits for one provider (or all connected providers when omitted). */
export async function refreshProviderUsage(providerId?: string, force = false) {
  const key = providerId ?? '__all__';
  usageLoading.value = { ...usageLoading.value, [key]: true };
  try {
    const result = await api.providers.usage(providerId, force);
    providerUsage.value = providerId ? { ...providerUsage.value, ...result } : { ...providerUsage.value, ...result };
  } catch {
    /* non-fatal: keep last known usage */
  } finally {
    usageLoading.value = { ...usageLoading.value, [key]: false };
  }
}

/** Shows what was saved, and what about it did not work. */
function connected(connection: Connected) {
  settings.value = connection.settings;
  if (connection.warning) {
    notice.value = connection.warning;
  }
}

export const saveKey = async (providerId: ProviderId, key: string) => {
  const result = await guarded(api.settings.setKey(providerId, key));
  if (result) {
    connected(result);
    void refreshProviderUsage(providerId, true);
  }

  return !!result;
};

export async function connectOllama(url: string) {
  const result = await guarded(api.settings.connectOllama(url));
  if (result) {
    settings.value = result;
  }

  return !!result;
}

export const clearKey = async (providerId: ProviderId) => {
  const result = await guarded(api.settings.clearKey(providerId));
  if (result) {
    settings.value = result;
    const next = { ...providerUsage.value };
    delete next[providerId];
    providerUsage.value = next;
  }
};

export const addCustomProvider = async (name: string, baseUrl: string, key: string) => {
  const result = await guarded(api.providers.addCustom(name, baseUrl, key));
  if (result) {
    connected(result);
  }

  return !!result;
};

export const removeCustomProvider = async (id: string) => void (settings.value = (await guarded(api.providers.removeCustom(id))) ?? settings.value);
