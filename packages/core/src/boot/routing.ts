// What the process hears and a user must be told of, or asked. The process holds no user's objects: it finds the user's container by
// owner each time (docs/user-scopes.md).
import { isChatCall } from '../ipc/chat-steering';
import { isWorkspaceCall } from '../ipc/workspace-forwarding';
import { currentAudience, runAsOwner } from '../ownership';
import type { Shutdown } from '../shutdown';
import type { AppUserContainer, ProcessScope } from './user';
import type { UserContainers } from './user-containers';
import { followUserFiles } from './user-files';

/** Joins the process's events to the users they are about. Call once, before the first container is opened. */
export function routeToUsers(processScope: ProcessScope, containers: UserContainers<AppUserContainer>, shutdown: Shutdown): void {
  const {
    models: { threads, cluster },
    services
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

  cluster?.serve(
    (method, args, ownerId) => runAsOwner(ownerId, () => containers.use(ownerId, (container) => container.answerRemote(method, args))),
    (method) => isChatCall(method) || isWorkspaceCall(method)
  );
  if (cluster) {
    followUserFiles(
      cluster,
      (ownerId) => containers.ifOpening(ownerId)?.then((container) => container.run(() => container.scope.parts.extensions.files.refresh())),
      shutdown
    );
  }
}
