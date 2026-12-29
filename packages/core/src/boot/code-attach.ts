import { getWriter } from '@langchain/langgraph';
import { currentChatId } from '../agent/file-stamps';
import type { ThreadStore } from '../threads';
import type { ComputeProvisioning } from '../provisioning/service';

/** What a workspace call says when no computer is attached and the server can start one. */
export const NO_COMPUTER_MESSAGE = 'No computer is attached to this project. Call provision_compute, then try again.';

type ChatScopes = Pick<ThreadStore, 'cached'>;

/** How long a start may take before the person is shown that one is under way: a computer that is already there answers sooner and shows nothing. */
export const SHOW_START_AFTER_MS = 500;

/** What the window is told about a start. */
export type StartStatus = { phase: 'starting' | 'ready' | 'failed'; detail?: string; at: number };

/** Writes to the run's stream from inside a tool call. Nothing where there is no run, as in a call made outside one. */
function announceToRun(status: StartStatus): void {
  try {
    getWriter()?.({ computer: status });
  } catch {
    // Not inside a run: nobody to tell.
  }
}

/**
 * A chat's first workspace call (a command, a file, a search) starts its computer without asking the model, when the administrator lets
 * chats start one without asking. A chat that never touches the workspace never starts one. With `ask` the call fails and names the
 * tool, so the person sees the question. When the start itself fails, the call says why (and the server logs it), instead of sending the model to a tool that
 * would only fail the same way without the reason being seen.
 */
export function createCodeAttach(
  provisioning: ComputeProvisioning,
  threads: ChatScopes,
  { announce = announceToRun, showAfterMs = SHOW_START_AFTER_MS }: { announce?: (status: StartStatus) => void; showAfterMs?: number } = {}
) {
  const failures = new Map<string, string>();

  const attach = async (): Promise<boolean> => {
    const chatId = currentChatId();
    const chat = chatId ? threads.cached(chatId) : null;
    if (!chatId || !chat || !provisioning.isAvailable() || provisioning.policy !== 'always') {
      return false;
    }

    // A start that takes a while is shown as one; a computer that is already there answers at once and shows nothing.
    let isShown = false;
    const timer = setTimeout(() => {
      isShown = true;
      announce({ phase: 'starting', at: Date.now() });
    }, showAfterMs);
    const result = await provisioning
      .provision({ ownerId: chat.ownerId, workspaceId: chat.workspaceId ?? '', startedBy: 'harness' })
      .finally(() => clearTimeout(timer));
    if (isShown) {
      announce({ phase: result.status === 'ready' ? 'ready' : 'failed', ...(result.status === 'ready' ? {} : { detail: result.message }), at: Date.now() });
    }

    if (result.status === 'ready') {
      failures.delete(chatId);

      return true;
    }

    failures.set(chatId, result.message);
    console.warn(`[provisioning] Starting a computer for a Code chat failed (${result.code}): ${result.message}`);

    return false;
  };

  const unavailableMessage = (): string | undefined => {
    if (!provisioning.isAvailable()) {
      return undefined;
    }

    const failure = failures.get(currentChatId());

    return failure ? `No computer is attached to this project, and starting one failed: ${failure} Call provision_compute to try again.` : NO_COMPUTER_MESSAGE;
  };

  return { attach, unavailableMessage };
}
