// What the process hears and a user must be told of, or asked. The process holds no user's objects: it finds the user's container by
// owner each time (docs/user-scopes.md).
import { currentAudience, LOCAL_OWNER_ID } from '../ownership';
import type { Shutdown } from '../shutdown';
import type { AppUserContainer, ProcessScope } from './user';
import type { UserContainers } from './user-containers';

/** Joins the process's events to the users they are about. Call once, before the first container is opened. */
export function routeToUsers(processScope: ProcessScope, containers: UserContainers<AppUserContainer>, shutdown: Shutdown): void {
  const {
    models: { threads },
    services,
    extensions: { plugins, sharedSkills }
  } = processScope;

  const containerOfChat = (chatId: string) => {
    const ownerId = threads.ownerOf(chatId);

    return ownerId === undefined ? undefined : containers.ifOpen(ownerId);
  };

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
}
