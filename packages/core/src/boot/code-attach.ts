import { currentChatId } from '../agent/file-stamps';
import type { ThreadStore } from '../db';
import type { ComputeProvisioning } from '../provisioning/service';

/** What a workspace call says when no computer is attached and the server can start one. */
export const NO_COMPUTER_MESSAGE = 'No computer is attached to this project. Call provision_compute, then try again.';

type ChatScopes = Pick<ThreadStore, 'cached'>;

/**
 * A chat's first workspace call (a command, a file, a search) starts its computer without asking the model, when the administrator lets
 * chats start one without asking. A chat that never touches the workspace never starts one. With `ask` the call fails and names the
 * tool, so the person sees the question. When the start itself fails, the call says why (and the server logs it), instead of sending the model to a tool that
 * would only fail the same way without the reason being seen.
 */
export function createCodeAttach(provisioning: ComputeProvisioning, threads: ChatScopes) {
  const failures = new Map<string, string>();

  const attach = async (): Promise<boolean> => {
    const chatId = currentChatId();
    const chat = chatId ? threads.cached(chatId) : null;
    if (!chatId || !chat || !provisioning.isAvailable() || provisioning.policy !== 'always') {
      return false;
    }

    const result = await provisioning.provision({ ownerId: chat.ownerId, workspaceId: chat.workspaceId ?? '', startedBy: 'harness' });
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
