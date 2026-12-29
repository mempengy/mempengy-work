import type { ThreadStore } from './threads';
import type { SandboxSettings } from './sandbox';
import type { Settings } from './settings';

/** The sandbox settings a chat's commands run under: the app's, switched on or off by the chat's own choice. */
export function threadSandbox(settings: Pick<Settings, 'sandbox'>, threads: Pick<ThreadStore, 'cachedSandboxChoice'>) {
  return (threadId?: string): SandboxSettings => {
    const choice = threadId ? threads.cachedSandboxChoice(threadId) : null;

    return choice === null ? settings.sandbox : { ...settings.sandbox, enabled: choice };
  };
}
