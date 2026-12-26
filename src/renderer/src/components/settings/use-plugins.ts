import { useEffect, useState } from 'preact/hooks';
import type { PluginsState } from '../../../../shared/ipc';
import { api } from '@/api';
import { errText } from './shared';

/** The plugin state from the main process, and the one request that may be changing it. */
export function usePlugins() {
  const [state, setState] = useState<PluginsState | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState('');
  const call = async (what: string, request: Promise<PluginsState>) => {
    setBusy(what);
    setErr('');
    try {
      setState(await request);

      return true;
    } catch (e) {
      setErr(errText(e));

      return false;
    } finally {
      setBusy(null);
    }
  };

  useEffect(() => {
    const off = window.pengy?.on('plugins:marketplacesAdded', () => {
      void api.plugins.state().then(setState, (error) => setErr(errText(error)));
    });
    void call('load', api.plugins.state());

    return off;
  }, []);

  return { state, setState, busy, err, call };
}

export type Plugins = ReturnType<typeof usePlugins>;
