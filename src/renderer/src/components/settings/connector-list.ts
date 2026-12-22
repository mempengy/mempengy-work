import { useEffect, useState } from 'preact/hooks';
import { type McpServerInfo } from '../../../../shared/ipc';
import { api } from '@/api';
import { errText } from './shared';

/** The configured connectors, and the calls that change them. */
export function useConnectorList() {
  const [list, setList] = useState<McpServerInfo[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [signing, setSigning] = useState<string | null>(null); // connector waiting for the browser
  const run = async (request: Promise<McpServerInfo[]>) => {
    setBusy(true);
    setErr('');
    try {
      setList(await request);

      return true;
    } catch (e) {
      setErr(errText(e));

      return false;
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => void run(api.mcp.list()), []);
  const signIn = async (serverName: string) => {
    setSigning(serverName);
    setErr('');
    try {
      setList(await api.mcp.signin(serverName));
    } catch (e) {
      const message = errText(e);
      if (!/cancelled/i.test(message)) {
        setErr(message);
      }

      setList(await api.mcp.list().catch(() => list));
    } finally {
      setSigning(null);
    }
  };

  return { list, busy, err, setErr, signing, run, signIn };
}
