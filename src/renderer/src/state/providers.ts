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
  return window.pengy?.on('providers:usage', (u) => {
    providerUsage.value = { ...providerUsage.value, [u.providerId]: u };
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

export async function startDeviceAuth(p: ProviderId) {
  const st = await guarded(api.providers.startDeviceAuth(p));
  if (st) {
    providerAuthStates.value = { ...providerAuthStates.value, [p]: st };
    if (st.status === 'pending') {
      void guarded(api.providers.openAuthUrl(p));
    }
  }

  return st;
}

export async function cancelDeviceAuth(p: ProviderId) {
  await guarded(api.providers.cancelDeviceAuth(p));
  providerAuthStates.value = { ...providerAuthStates.value, [p]: { providerId: p, status: 'idle' } };
}

export async function openProviderAuthUrl(p: ProviderId) {
  await guarded(api.providers.openAuthUrl(p));
}

/** Fetches usage limits for one provider (or all connected providers when omitted). */
export async function refreshProviderUsage(providerId?: string, force = false) {
  const key = providerId ?? '__all__';
  usageLoading.value = { ...usageLoading.value, [key]: true };
  try {
    const res = await api.providers.usage(providerId, force);
    providerUsage.value = providerId ? { ...providerUsage.value, ...res } : { ...providerUsage.value, ...res };
  } catch {
    /* non-fatal: keep last known usage */
  } finally {
    usageLoading.value = { ...usageLoading.value, [key]: false };
  }
}

/** Shows what was saved, and what about it did not work. */
function connected(r: Connected) {
  settings.value = r.settings;
  if (r.warning) {
    notice.value = r.warning;
  }
}

export const saveKey = async (p: ProviderId, key: string) => {
  const r = await guarded(api.settings.setKey(p, key));
  if (r) {
    connected(r);
    void refreshProviderUsage(p, true);
  }

  return !!r;
};

export async function connectOllama(url: string) {
  const r = await guarded(api.settings.connectOllama(url));
  if (r) {
    settings.value = r;
  }

  return !!r;
}

export const clearKey = async (p: ProviderId) => {
  const r = await guarded(api.settings.clearKey(p));
  if (r) {
    settings.value = r;
    const next = { ...providerUsage.value };
    delete next[p];
    providerUsage.value = next;
  }
};

export const addCustomProvider = async (name: string, baseUrl: string, key: string) => {
  const r = await guarded(api.providers.addCustom(name, baseUrl, key));
  if (r) {
    connected(r);
  }

  return !!r;
};

export const removeCustomProvider = async (id: string) => void (settings.value = (await guarded(api.providers.removeCustom(id))) ?? settings.value);
