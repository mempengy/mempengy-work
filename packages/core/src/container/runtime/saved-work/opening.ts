import { currentCallSignal, runWithCallSignal } from '../../../call-signal';

/** A project's folder being made ready, and the callers that still want it. */
export type Progress = (phase: 'project' | 'restoring') => void;

interface Opening {
  listeners: Set<Progress>;
  phase?: 'project' | 'restoring';
  done: Promise<string[]>;
  controller: AbortController;
  waiting: number;
}

/** Share the clone and restore, and cancel only when the last interested caller stops. */
export class ProjectOpenings {
  private readonly openings = new Map<string, Opening>();

  open(projectId: string, prepare: (onProgress: Progress) => Promise<string[]>, onProgress: Progress): Promise<string[]> {
    let opening = this.openings.get(projectId);
    if (!opening) {
      const controller = new AbortController();
      const listeners = new Set<Progress>();
      const done = runWithCallSignal(controller.signal, () =>
        prepare((phase) => {
          opening!.phase = phase;
          listeners.forEach((listener) => listener(phase));
        })
      );
      opening = { done, controller, waiting: 0, listeners };
      this.openings.set(projectId, opening);
      done.catch(() => this.openings.delete(projectId));
    }

    const current = opening;
    const signal = currentCallSignal();
    const cancel = () => {
      current.listeners.delete(onProgress);
      if (--current.waiting === 0) {
        current.controller.abort();
      }
    };

    current.waiting++;
    current.listeners.add(onProgress);
    if (current.phase) {
      onProgress(current.phase);
    }

    if (signal?.aborted) {
      cancel();
    } else {
      signal?.addEventListener('abort', cancel, { once: true });
    }

    return current.done.finally(() => {
      signal?.removeEventListener('abort', cancel);
      current.listeners.delete(onProgress);
      current.phase = undefined;
    });
  }
}
