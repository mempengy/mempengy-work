import { getCurrentThreadId, getRunSignal } from '../providers/thread-context';
import { broadcast } from '../../push';

/** The MCP transport retries its original request once the authorization callback resolves. */
export class ConnectorSignIn {
  private readonly pending = new Map<string, Map<(error?: Error) => void, string>>();

  waitingFor(threadId: string): string[] {
    return [...this.pending].filter(([, listeners]) => [...listeners.values()].includes(threadId)).map(([name]) => name);
  }

  async wait(name: string) {
    const threadId = getCurrentThreadId();
    const signal = getRunSignal();
    if (!threadId || !signal || signal.aborted) {
      throw new Error('Connector sign-in required');
    }

    const listeners = this.pending.get(name) ?? new Map();
    this.pending.set(name, listeners);
    const timeout = AbortSignal.any([signal, AbortSignal.timeout(300000)]);
    const waiting = new Promise<void>((resolve, reject) => {
      const cancel = () => finish(new Error('Connector sign-in cancelled or timed out'));
      const finish = (error?: Error) => {
        timeout.removeEventListener('abort', cancel);
        listeners.delete(finish);
        if (!listeners.size) {
          this.pending.delete(name);
        }

        if (![...listeners.values()].includes(threadId)) {
          broadcast('mcp:waiting', { threadId, name, waiting: false });
        }

        if (error) {
          reject(error);
        } else {
          resolve();
        }
      };

      listeners.set(finish, threadId);
      timeout.addEventListener('abort', cancel, { once: true });
    });
    broadcast('mcp:waiting', { threadId, name, waiting: true });

    return waiting;
  }

  finish(name: string, error?: Error) {
    for (const listener of this.pending.get(name)?.keys() ?? []) {
      listener(error);
    }
  }

  close() {
    for (const name of this.pending.keys()) {
      this.finish(name, new Error('Connector closed'));
    }
  }
}
