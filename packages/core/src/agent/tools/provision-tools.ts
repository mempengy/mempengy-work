import { tool } from 'langchain';
import { z } from 'zod';
import type { ProvisionResult } from '../../provisioning/types';
import { safe, threadOf, type ToolConfig } from './tool-helpers';

/** What the tool needs of the server: whose chat this is, which workspace, and to start a computer. */
export interface ProvisionAccess {
  /** Whether the server can start a computer now: the tool is offered only then. */
  isAvailable(): boolean;
  profiles(): { id: string; label: string }[];
  /** The owner and workspace of a chat, or null when it has none. */
  scopeOf(chatId: string): { ownerId: string; workspaceId: string } | null;
  provision(request: { ownerId: string; workspaceId: string; profile?: string }): Promise<ProvisionResult>;
}

/** What the model is told of an outcome: a plain sentence it can act on. */
export function describeProvision(result: ProvisionResult): string {
  if (result.status === 'ready') {
    return result.wasStarted
      ? 'Done: a computer was started for this project and is connected. Run your workspace tools now.'
      : 'A computer is already attached to this project and connected. Run your workspace tools.';
  }

  return `Error (${result.code}): ${result.message}`;
}

/**
 * Starts the computer that runs this project's commands and files, when none is attached. It waits until the computer is connected, and
 * is safe to call twice: a second call finds the first. The approval card, when the administrator asks for one, is the policy's.
 */
export function provisionTools(access: ProvisionAccess) {
  return [
    tool(
      safe(async ({ profile }: { profile?: string }, config: ToolConfig) => {
        const scope = access.scopeOf(threadOf(config));
        if (!scope) {
          return 'Error (failed): This chat has no owner, so no computer can be started for it.';
        }

        return describeProvision(await access.provision({ ...scope, profile }));
      }),
      {
        name: 'provision_compute',
        description:
          "Start the computer that runs this project's shell commands, files, searches and jobs. Call it when a workspace tool says no computer is attached; it waits until the computer is ready and is safe to call again. It is not needed for the web, artifacts or plans.",
        schema: z.object({
          profile: z
            .string()
            .optional()
            .describe(
              `The kind of computer, when the user has a choice. Leave out for the default.${
                access.profiles().length
                  ? ` One of: ${access
                      .profiles()
                      .map((known) => known.id)
                      .join(', ')}.`
                  : ''
              }`
            )
        })
      }
    )
  ];
}
