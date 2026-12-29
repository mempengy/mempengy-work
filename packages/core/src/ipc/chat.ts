import { steerChatActions, type LocalActions } from './chat-steering';
import type { Deps, Handlers } from './types';

/** The `jobs` channels. Jobs are one list for everyone, so each call is held to the chat the job is in. */
function jobHandlers({ jobs, sessions }: Deps) {
  /** A job that is not there is left to the call itself to answer. */
  const assertOwnedJob = async (jobId: string) => {
    const job = jobs.get(jobId);
    if (job) {
      // Answered as for a job that does not exist, so that an id says nothing of another user's.
      await sessions.assertOwned(job.threadId).catch(() => {
        throw new Error('No such job.');
      });
    }
  };

  return {
    'jobs:list': async (_e, threadId) => {
      await sessions.assertOwned(threadId);

      return jobs.list(threadId);
    },
    'jobs:output': async (_e, id, from) => {
      await assertOwnedJob(id);

      return jobs.read(id, from);
    },
    'jobs:kill': async (_e, id) => {
      await assertOwnedJob(id);
      jobs.kill(id);
    },
    'jobs:clear': async (_e, threadId) => {
      await sessions.assertOwned(threadId);
      jobs.clearFinished(threadId);
    }
  } satisfies Partial<Handlers>;
}

/** What steers a chat's waiting messages and sub-agents. The queue is kept in memory, so the chat is loaded, which only its owner can do, before it is touched. */
function queueHandlers({ sessions, runs }: Deps) {
  return {
    'queue:remove': async (_e, threadId, id) => {
      await sessions.ensure(threadId);
      sessions.unqueue(threadId, id);
    },
    'queue:sendNow': async (_e, threadId, id) => {
      await sessions.ensure(threadId);

      return runs.sendNow(threadId, id);
    },
    'queue:clear': async (_e, threadId) => {
      await sessions.ensure(threadId);
      sessions.clearQueue(threadId);
    },
    'queue:release': async (_e, threadId, id) => {
      await sessions.ensure(threadId);

      return runs.releaseToChat(threadId, id);
    },
    'subagent:steer': async (_e, threadId, task, text) => {
      await sessions.ensure(threadId);

      return runs.messageSubagent(threadId, task, text);
    },
    'queue:resume': async (_e, threadId) => {
      await sessions.ensure(threadId);
      sessions.resumeQueue(threadId);
      runs.resumeQueue(threadId);
    }
  } satisfies Partial<Handlers>;
}

/** The `chat` channels. */
export const chatHandlers = (deps: Deps) => {
  const { sessions, runs, submission, sinkFor } = deps;
  const typed = {
    'chat:snapshot': async (_e, id) => {
      await sessions.ensure(id);

      return sessions.snapshot(id);
    },
    'chat:submit': async (_e, threadId, text, attachments) => {
      await sessions.assertOwned(threadId);

      return submission.submit(threadId, text, attachments);
    },
    'agent:send': async (_e, threadId, text, atts = []) => {
      await sessions.assertOwned(threadId);
      void runs.start(threadId, text, atts);
    },
    'agent:resume': async (_e, threadId, decisions) => {
      await sessions.assertOwned(threadId);

      return runs.resume(threadId, decisions);
    },
    'agent:answer': async (_e, threadId, callId, answers) => {
      await sessions.assertOwned(threadId);

      return runs.answer(threadId, callId, answers);
    },
    'agent:stop': async (_e, threadId) => {
      await sessions.assertOwned(threadId);

      return runs.stop(threadId);
    },
    ...queueHandlers(deps),
    'agent:resumeLost': async (_e, threadId) => {
      await sessions.assertOwned(threadId);

      return runs.resumeLost(threadId);
    },
    'agent:compact': async (_e, threadId) => {
      await sessions.assertOwned(threadId);

      return runs.compact(threadId);
    }
  } satisfies Partial<Handlers>;
  const local = typed as unknown as LocalActions;

  const steered = steerChatActions(deps, local);

  return {
    ...jobHandlers(deps),
    'chat:attach': (e) => {
      const sink = sinkFor(e.sender);
      sessions.detach(sink);

      return sessions.attach(sink);
    },
    'chat:snapshot': typed['chat:snapshot'],
    ...(steered as unknown as Partial<Handlers>)
  } satisfies Partial<Handlers>;
};

/**
 * The same calls for a chat at rest, where no agent is: nothing runs, no job is kept, and the waiting messages are as the data has them.
 */
export const chatRestHandlers = ({ sessions, sinkFor }: Pick<Deps, 'sessions' | 'sinkFor'>) =>
  ({
    'chat:attach': (e) => {
      const sink = sinkFor(e.sender);
      sessions.detach(sink);

      return sessions.attach(sink);
    },
    'chat:snapshot': async (_e, id) => {
      await sessions.ensure(id);

      return sessions.snapshot(id);
    },
    'jobs:list': async (_e, threadId) => {
      await sessions.assertOwned(threadId);

      return [];
    },
    'jobs:output': () => {
      throw new Error('No such job.');
    },
    'jobs:kill': () => undefined,
    'jobs:clear': (_e, threadId) => sessions.assertOwned(threadId),
    'agent:stop': (_e, threadId) => sessions.assertOwned(threadId),
    'queue:remove': async (_e, threadId, id) => {
      await sessions.ensure(threadId);
      sessions.unqueue(threadId, id);
    },
    'queue:clear': async (_e, threadId) => {
      await sessions.ensure(threadId);
      sessions.clearQueue(threadId);
    }
  }) satisfies Partial<Handlers>;
