// The git, `gh` and proxy settings of the container, kept in step with the hosts the control plane serves.
import { join } from 'node:path';
import { setGitHeaders } from '../../sandbox';
import { GIT_APPROVAL_HEADER } from '../protocol';
import { ghEnvironment, gitEnvironment, proxyEnvironment, setCommandEnvironment, startGhRelay } from './git';
import type { ControlSession } from './session';

export interface CommandEnvironmentParts {
  dataDir: string;
  proxy?: string;
  hosts: () => string[];
  /** The chats whose approvals a chat may use: its own, and those of the chats that started it. */
  approvalsOf: (chatId: string) => string[];
}

export function openCommandEnvironment(session: ControlSession, { dataDir, proxy, hosts, approvalsOf }: CommandEnvironmentParts) {
  const socket = join(dataDir, 'gh.sock');
  const apply = () =>
    setCommandEnvironment({
      ...gitEnvironment(session, hosts()),
      ...proxyEnvironment(proxy, session.serverUrl),
      ...ghEnvironment(join(dataDir, 'gh'), socket, hosts())
    });
  apply();
  setGitHeaders((chatId) => {
    const approvals = approvalsOf(chatId).flatMap((each) => session.gitApprovals.ofChat(each));

    return approvals.length ? [`${GIT_APPROVAL_HEADER}: ${approvals.join(',')}`] : [];
  });
  const relay = startGhRelay(session, socket, hosts);

  const close = () => {
    setGitHeaders(undefined);
    relay.close();
  };

  return { apply, close };
}
