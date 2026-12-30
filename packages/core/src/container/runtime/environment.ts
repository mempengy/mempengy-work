// The git, `gh` and proxy settings of the container, kept in step with the hosts the control plane serves.
import { join } from 'node:path';
import { ghEnvironment, gitEnvironment, proxyEnvironment, setCommandEnvironment, startGhRelay } from './git';
import type { ControlSession } from './session';

export interface CommandEnvironmentParts {
  dataDir: string;
  proxy?: string;
  hosts: () => string[];
}

export function openCommandEnvironment(session: ControlSession, { dataDir, proxy, hosts }: CommandEnvironmentParts) {
  const socket = join(dataDir, 'gh.sock');
  const apply = () =>
    setCommandEnvironment({
      ...gitEnvironment(session, hosts()),
      ...proxyEnvironment(proxy, session.serverUrl),
      ...ghEnvironment(join(dataDir, 'gh'), socket, hosts())
    });
  apply();
  const relay = startGhRelay(session, socket, hosts);

  return { apply, close: () => relay.close() };
}
