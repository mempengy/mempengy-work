/** Everything the workers say in their own words: the task list, the notifications and the tool rows. */
export const workerCopy = {
  title: 'Workers',
  merged: 'Merged',
  discarded: 'Discarded',
  interrupted: 'Interrupted',
  needsOk: 'Needs your OK',
  needsYou: (name: string | number | null | undefined) => `${name} needs you`,
  many: (count: string | number | null | undefined) => `${count} workers need you`,
  oneWaiting: (name: string | number | null | undefined) => `${name} is waiting for your OK. Open it.`,
  chatTitle: (name: string) => `Worker · ${name}`,
  parentGone: 'The chat that started this worker is gone.',
  wake: (name: string, status: string) => `Worker ${name} ${status === 'done' ? 'finished' : 'failed'}`,
  notification: (outcome: string) => `Worker ${outcome}`,
  tools: {
    worker_spawn: ['Started the worker {x}', 'Starting the worker {x}'],
    worker_status: ['Checked on the workers', 'Checking on the workers'],
    worker_merge: ['Merged the work of {x}', 'Merging the work of {x}', 'a worker'],
    worker_discard: ['Discarded the worker {x}', 'Discarding the worker {x}']
  }
} as const;
