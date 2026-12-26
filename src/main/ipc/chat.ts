import type { Deps, Handlers } from './types';

/** The `chat` channels. */
export const chatHandlers = ({ jobs, sessions, runs, submission, sinkFor }: Deps) =>
  ({
    'jobs:list': (_e, threadId) => jobs.list(threadId),
    'jobs:output': (_e, id, from) => jobs.output(id, from),
    'jobs:kill': (_e, id) => jobs.kill(id),
    'jobs:clear': (_e, threadId) => jobs.clearFinished(threadId),
    'chat:attach': (e) => {
      const sink = sinkFor(e.sender);
      sessions.detach(sink);

      return sessions.attach(sink);
    },
    'chat:snapshot': async (_e, id) => {
      await sessions.ensure(id);

      return sessions.snapshot(id);
    },
    'chat:submit': (_e, threadId, text, attachments) => submission.submit(threadId, text, attachments),
    'agent:send': (_e, threadId, text, atts = []) => void runs.start(threadId, text, atts),
    'agent:resume': (_e, threadId, decisions) => runs.resume(threadId, decisions),
    'agent:answer': (_e, threadId, callId, answers) => runs.answer(threadId, callId, answers),
    'agent:stop': (_e, threadId) => runs.stop(threadId),
    'queue:remove': (_e, threadId, id) => sessions.unqueue(threadId, id),
    'queue:sendNow': (_e, threadId, id) => runs.sendNow(threadId, id),
    'queue:clear': (_e, threadId) => sessions.clearQueue(threadId),
    'queue:release': (_e, threadId, id) => runs.releaseToChat(threadId, id),
    'subagent:steer': (_e, threadId, task, text) => runs.messageSubagent(threadId, task, text),
    'queue:resume': (_e, threadId) => {
      sessions.resumeQueue(threadId);
      runs.resumeQueue(threadId);
    },
    'agent:compact': (_e, threadId) => runs.compact(threadId)
  }) satisfies Partial<Handlers>;
