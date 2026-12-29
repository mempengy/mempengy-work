// What the process hears and a user must be told of, or asked. The process holds no user's objects: it finds the user's container by
// owner each time (docs/user-scopes.md).
import { Synced } from '../cluster';
import { isChatCall } from '../ipc/chat-steering';
import { isWorkspaceCall } from '../ipc/workspace-forwarding';
import { currentAudience, LOCAL_OWNER_ID, runAsOwner } from '../ownership';
import type { Shutdown } from '../shutdown';
import type { AppUserContainer, ProcessScope } from './user';
import type { UserContainers } from './user-containers';

/** Sets up how each server says which user's settings or connectors it changed. */
export function createUserSync({ cluster }: ProcessScope['models']): ProcessScope['synced'] {
  return cluster && { settings: new Synced(cluster, 'settings'), connectors: new Synced(cluster, 'connectors') };
}

/** Another server changed a user's files: a container that is open reads them again in place. One that is not will read them when it opens. */
export function followOtherServers(synced: NonNullable<ProcessScope['synced']>, containers: UserContainers<AppUserContainer>, shutdown: Shutdown): void {
  const onUser = (apply: (container: AppUserContainer) => void | Promise<void>) => (body: unknown) => {
    const opening = containers.ifOpening((body as { ownerId: string }).ownerId);

    return opening?.then((container) => container.run(() => apply(container)));
  };

  shutdown.add('settings sync', synced.settings.listen(onUser((container) => container.scope.parts.models.settings.reload())));
  shutdown.add('connectors sync', synced.connectors.listen(onUser((container) => container.scope.parts.extensions.mcp.reload())));
}

/** Joins the process's events to the users they are about. Call once, before the first container is opened. */
export function routeToUsers(processScope: ProcessScope, containers: UserContainers<AppUserContainer>, shutdown: Shutdown): void {
  const {
    models: { threads, cluster },
    services,
    extensions: { plugins, sharedSkills },
    synced
  } = processScope;

  const containerOfChat = (chatId: string) => {
    const ownerId = threads.ownerOf(chatId);

    return ownerId === undefined ? undefined : containers.ifOpen(ownerId);
  };

  // A computer that does not come back in time cuts off the runs that were waiting on it: they end as cut off, ready to resume.
  services.runtimes.onGaveUp((chatIds) => {
    for (const chatId of chatIds) {
      const container = containerOfChat(chatId);
      container?.run(() => container.scope.parts.agent.agent.stopLost(chatId));
    }
  });

  // A job that ends starts work, so its owner's container is opened for it.
  services.jobs.onEnd((job) => {
    const ownerId = threads.ownerOf(job.threadId) ?? currentAudience()?.ownerId;
    if (ownerId) {
      void containers
        .use(ownerId, (container) => container.scope.parts.runs.runs.workFinished(job.threadId))
        .catch((error: unknown) => console.warn('[users] Could not tell a chat that its job ended:', error));
    }
  });

  // A command's git traffic is served only while a run of its chat is going.
  services.git.bind({
    isRunning: (chatId) => {
      const container = containerOfChat(chatId);

      return container ? container.run(() => container.scope.parts.runs.runs.isBusy(chatId)) : false;
    }
  });

  // A change to what is installed brings the shell's copy of the skills up to date, for whoever made the change.
  for (const changed of [sharedSkills.changed, plugins.changed]) {
    shutdown.add(
      'skills copy',
      changed.on(() => {
        const ownerId = currentAudience()?.ownerId ?? LOCAL_OWNER_ID;
        const container = containers.ifOpen(ownerId);
        void container?.run(() => container.scope.parts.extensions.skillSources(null)).catch((error: unknown) => console.warn('[skills]', error));
      })
    );
  }

  cluster?.serve(
    (method, args, ownerId) => runAsOwner(ownerId, () => containers.use(ownerId, (container) => container.answerRemote(method, args))),
    (method) => isChatCall(method) || isWorkspaceCall(method)
  );
  if (synced) {
    followOtherServers(synced, containers, shutdown);
  }
}
