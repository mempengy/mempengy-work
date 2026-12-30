// The control plane's side of the window calls (docs/container-contract.md): the handlers of one user that need no agent, no project
// files and no feature's working half.
import { asCalls, type Call } from './call';
import { chatRestHandlers } from './chat';
import { refuseOtherChats } from './chat-ownership';
import { dataDataHandlers } from './data';
import { extensionsDataHandlers, extensionsLiveHandlers, type ExtensionsAtRest } from './extensions';
import { commentFirstHalves, commentRestHandlers, documentDataHandlers } from './files';
import { gitCredentialHandlers, type GitCredentialAccess } from './git-credentials';
import { settingsDataHandlers } from './settings';
import type { SettingsMutator } from '../provider-connections';
import type { DataTransfer } from '../transfer/service';
import { environmentHandlers } from './shell';
import type { FirstHalves } from './split';
import { threadDataHandlers, threadFirstHalves, threadRestHandlers } from './threads';
import type { Deps, Handlers } from './types';

/** What the control plane's handlers work with: nothing that runs anything. */
export type ControlDeps = Pick<
  Deps,
  | 'settings'
  | 'connections'
  | 'providers'
  | 'providerAuth'
  | 'usage'
  | 'isNameTaken'
  | 'threads'
  | 'transcripts'
  | 'projects'
  | 'attachments'
  | 'sessions'
  | 'searchFeatures'
  | 'isBusy'
  | 'artifacts'
  | 'comments'
  | 'sinkFor'
> &
  ExtensionsAtRest & {
    mutateSettings?: SettingsMutator;
    gitCredentials: GitCredentialAccess;
    transfer: Pick<DataTransfer, 'usage' | 'status'>;
  };

export interface ControlHandlers {
  /** `data` and `secret` channels: always answered here. */
  answers: Record<string, Call>;
  /** `live` channels as they are answered for a chat at rest, when no container is ready. */
  atRest: Record<string, Call>;
  /** The first halves of `split` channels. */
  firstHalves: Record<string, Call>;
}

/** Desktop answers the data channels with the very same handlers. The control plane has no folders, so no chat has one. */
export function controlDataHandlers(deps: ControlDeps & Pick<Deps, 'rootIfAny'>) {
  return {
    ...threadDataHandlers(deps),
    ...documentDataHandlers(deps),
    ...settingsDataHandlers(deps),
    ...extensionsDataHandlers(deps),
    ...dataDataHandlers(deps),
    ...gitCredentialHandlers(deps),
    ...environmentHandlers()
  } satisfies Partial<Handlers>;
}

export function createControlHandlers(base: ControlDeps): ControlHandlers {
  const deps = { ...base, rootIfAny: () => null };
  const guard = (handlers: object) => asCalls(refuseOtherChats(handlers as Handlers, deps.threads));
  const atRest = {
    ...chatRestHandlers(deps),
    ...threadRestHandlers(deps),
    ...commentRestHandlers(deps),
    ...extensionsLiveHandlers(deps)
  };
  const firstHalves: FirstHalves = { ...commentFirstHalves(deps), ...threadFirstHalves(deps) };

  return { answers: guard(controlDataHandlers(deps)), atRest: guard(atRest), firstHalves: guard(firstHalves) };
}
