import { useEffect, useState } from 'preact/hooks';
import { api } from '@/api';
import { allThreads, settings } from '@/state';
import type { ThreadEnvironment } from '../../../../shared/ipc';
import { usePaneThreadId } from '@/pane-context';

/** A chat's folder and sandbox choice, read again when chats change or `refreshKey` does. Null until known, or with no chat. */
export function useThreadEnvironment(threadId: string | null | undefined, refreshKey?: unknown): ThreadEnvironment | null {
  const [environment, setEnvironment] = useState<ThreadEnvironment | null>(null);
  const rows = allThreads.value;
  useEffect(() => {
    let isStale = false;
    if (!threadId) {
      return setEnvironment(null);
    }

    api.threads.environment(threadId).then(
      (next) => !isStale && setEnvironment(next),
      () => !isStale && setEnvironment(null)
    );

    return () => void (isStale = true);
  }, [threadId, rows, refreshKey]);

  return environment;
}

/** As `useThreadSandbox`, for an approval card: one given no chat belongs to the chat of its pane. */
export function useApprovalSandbox(threadId: string | undefined) {
  const paneThreadId = usePaneThreadId();

  return useThreadSandbox(threadId ?? paneThreadId);
}

/** The sandbox settings a chat's commands run under. With no chat, or before its choice is known, the app's. */
export function useThreadSandbox(threadId: string | null | undefined) {
  const environment = useThreadEnvironment(threadId);
  const shared = settings.value?.sandbox ?? { enabled: true, network: true };

  return { ...shared, enabled: environment?.sandbox ?? shared.enabled };
}
