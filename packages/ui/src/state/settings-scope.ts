import { signal } from '@preact/signals';
import { createContext } from 'preact';
import { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { PublicSettings, SettingsPatch } from '@mempengy/shared/ipc';
import { apiAtPlace, currentPlace, invokeAtPlace } from '../api';
import { guarded, notice } from './notice';
import { activeProjectId, places } from './library';
import { personaName, providerLabel, settings, settingsOpen, setHostSettings } from './settings';

/** A dialog owns its snapshot and its request destination for the lifetime of its panels. */
export function createSettingsScope(placeId: string | null, snapshot: PublicSettings | null, projectId: string | null = null) {
  const api = apiAtPlace(placeId);
  const scopedSettings = signal(snapshot);
  let revision = 0;
  const saveSettings = async (pending: Promise<PublicSettings>) => {
    const request = ++revision;
    const result = await pending;
    if (request !== revision) {
      return undefined;
    }

    scopedSettings.value = result;
    if (currentPlace.peek() === placeId) {
      // A different project may have opened on this host while the dialog was up.
      const live = settings.peek();
      setHostSettings(live ? { ...result, workspace: live.workspace, recents: live.recents } : result);
    }

    return result;
  };

  const applySettings = (pending: Promise<PublicSettings>) => guarded(saveSettings(pending));

  return {
    placeId,
    projectId,
    api,
    settings: scopedSettings,
    personaName: () => personaName(scopedSettings.value),
    providerLabel: (id: string) => providerLabel(id, scopedSettings.value),
    saveSettings,
    applySettings,
    updateSettings: (patch: SettingsPatch) => applySettings(api.settings.update(patch)),
    selectModelVariant: (model: string, variant: string) => applySettings(api.settings.selectModelVariant(model, variant))
  };
}

export type SettingsScope = ReturnType<typeof createSettingsScope>;
export const settingsPlace = signal<string | null | undefined>(undefined);
export const SettingsContext = createContext<SettingsScope | null>(null);

/** Shared controls also appear in the composer, onboarding and the plugins page. */
export function useSettingsScope() {
  const scope = useContext(SettingsContext);
  const placeId = scope ? scope.placeId : currentPlace.value;
  const live = useMemo(() => ({ ...createSettingsScope(placeId, null), settings, personaName, providerLabel }), [placeId]);

  return scope ?? live;
}

export function useSettingsSession(open: boolean, isDialog = true) {
  const [session, setSession] = useState<SettingsScope | null>(null);
  const [isLoading, setLoading] = useState(false);
  const request = useRef({ revision: 0 }).current;
  useEffect(() => {
    if (!isDialog) {
      return;
    }

    settingsPlace.value = open ? session?.placeId : undefined;

    return () => {
      settingsPlace.value = undefined;
    };
  }, [open, session, isDialog]);

  const applyScope = useCallback(
    async (nextScope: string) => {
      const revision = ++request.revision;
      const placeId = nextScope || null;
      const projectId = placeId === currentPlace.peek() ? activeProjectId.peek() : null;
      notice.value = null;
      setLoading(true);
      const result = await guarded(invokeAtPlace(placeId, 'settings:get'));
      if (revision !== request.revision || (isDialog && !settingsOpen.peek())) {
        return;
      }

      setLoading(false);
      if (result) {
        setSession(createSettingsScope(placeId, result, projectId));
      }
    },
    [isDialog, request]
  );

  useEffect(() => {
    if (!open) {
      return;
    }

    notice.value = null;
    setLoading(false);
    const placeId = currentPlace.peek();
    const projectId = activeProjectId.peek();
    const snapshot = settings.peek();
    if (snapshot) {
      setSession(createSettingsScope(placeId, snapshot, projectId));
    } else {
      const revision = ++request.revision;
      void guarded(invokeAtPlace(placeId, 'settings:get')).then((result) => {
        if (result && revision === request.revision) {
          setSession(createSettingsScope(placeId, result, projectId));
        }
      });
    }

    return () => {
      request.revision++;
    };
  }, [open, request]);

  const currentPlaces = places.value;
  useEffect(() => {
    if (open && session?.placeId && !currentPlaces.some((host) => host.id === session.placeId)) {
      void applyScope('');
    }
  }, [open, session?.placeId, currentPlaces, applyScope]);

  return { session, isLoading, applyScope };
}
