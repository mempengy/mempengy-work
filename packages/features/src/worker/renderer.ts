import type { RendererFeature } from '@mempengy/feature-api/renderer';
import { workerCopy } from '@mempengy/shared/features/worker/copy';
import { worker } from '@mempengy/shared/features/worker/shared';
import { registerWorkers } from './window/register';

export const workerRenderer: RendererFeature = {
  manifest: worker,
  start: registerWorkers,
  toolWords: {
    worker_spawn: [...workerCopy.tools.worker_spawn, (arg) => arg('name')],
    worker_status: [...workerCopy.tools.worker_status],
    worker_merge: [...workerCopy.tools.worker_merge.slice(0, 2), (arg) => arg('name') || workerCopy.tools.worker_merge[2]] as [
      string,
      string,
      (arg: (key: string) => string) => string
    ],
    worker_discard: [...workerCopy.tools.worker_discard, (arg) => arg('name')]
  },
  preview: {
    list: () => [
      { threadId: 'w1', name: 'auth-tests', branch: 'pengy/auth-tests-a1b2c3', status: 'running', summary: '', createdAt: Date.now() - 60_000, waiting: true },
      {
        threadId: 'w2',
        name: 'docs',
        branch: 'pengy/docs-d4e5f6',
        status: 'done',
        summary: 'Wrote the API docs.',
        createdAt: Date.now() - 600_000,
        waiting: false
      }
    ]
  }
};
