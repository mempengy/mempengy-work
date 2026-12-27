/** The app's settings, as the main process last sent them. */
import { signal } from '@preact/signals';
import type { IpcInvoke, PublicSettings } from '../../../shared/ipc';
import { DEFAULT_PERSONA } from '../../../shared/ipc';
import { api, currentPlace } from '../api';
import { guarded } from './notice';

export const settings = signal<PublicSettings | null>(null);

/** What the assistant is called: the persona name from Settings. Use it wherever the UI speaks of the agent; "Mempengy" is the app. */
export const personaName = (current = settings.value) => current?.profile.personaName || DEFAULT_PERSONA;
export const settingsOpen = signal(false);
export const settingsTab = signal<
  | 'providers'
  | 'models'
  | 'usage'
  | 'plugins'
  | 'connectors'
  | 'skills'
  | 'profile'
  | 'instructions'
  | 'clouds'
  | 'features'
  | 'data'
  | 'advanced'
  | `contrib:${string}`
>('providers');

/** Brings the welcome dialog back over wherever the user is. */
export async function restartOnboarding() {
  const result = await guarded(api.settings.restartOnboarding());
  if (!result) {
    return;
  }

  settingsOpen.value = false;
  settings.value = result;
}

export function setHostSettings(result: PublicSettings) {
  settings.value = currentPlace.peek() ? { ...result, onboarded: true } : result;

  return settings.value;
}

export async function saveSettings(pending: Promise<PublicSettings>) {
  const place = currentPlace.peek();
  const result = await pending;

  return currentPlace.peek() === place ? setHostSettings(result) : undefined;
}

export const applySettings = (pending: Promise<PublicSettings>) => guarded(saveSettings(pending));

export const updateSettings = (patch: Parameters<IpcInvoke['settings:update']>[0]) => applySettings(api.settings.update(patch));

export const setVariant = async (model: string, variant: string) => applySettings(api.settings.setVariant(model, variant));

export const selectModelVariant = async (model: string, variant: string) => applySettings(api.settings.selectModelVariant(model, variant));

export const pickWorkspace = async () => void (settings.value = (await guarded(api.workspace.pick())) ?? settings.value);

export const setWorkspace = async (path: string) => void (settings.value = (await guarded(api.workspace.set(path))) ?? settings.value);

export const providerLabel = (id: string, current = settings.value) =>
  current?.customProviders.find((provider) => provider.id === id)?.name ?? current?.providers.find((provider) => provider.id === id)?.label ?? id;
