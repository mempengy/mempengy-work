import { tool } from 'langchain';
import { z } from 'zod';
import { safe, threadOf, type ToolConfig } from './tool-helpers';

/** What the git tool needs of the person's credentials: which hosts there are, and to let this chat use one. */
export interface GitAccess {
  /** The credentials of whoever owns the chat, without their secrets. */
  describe(chatId: string): Promise<{ id: string; label: string; host: string; pathPrefix: string }[]>;
  /** Lets the chat's commands use this credential for the rest of the chat. False when the person's yes did not arrive. */
  allow(chatId: string, credentialId: string): Promise<boolean>;
  /** The credential for a host and path, among those the chat's owner has. */
  find(chatId: string, host: string, path: string): Promise<{ id: string; label: string; host: string } | null>;
}

/**
 * Asks to let this chat's git commands use the person's credential for a host. The approval card is the policy's (`git-access` asks in every
 * mode); once approved, the proxy adds the credential to requests for that host, and the commands never hold it.
 */
export function gitTools(access: GitAccess) {
  return [
    tool(
      safe(async ({ host, path }: { host?: string; path?: string }, config: ToolConfig) => {
        const chatId = threadOf(config);
        if (!host) {
          const known = await access.describe(chatId);
          if (!known.length) {
            return 'The user has no git credentials set up. Say so, and suggest adding one under Settings, Git credentials.';
          }

          return `Hosts with a credential: ${known.map((credential) => `${credential.host}${credential.pathPrefix ? `/${credential.pathPrefix.replace(/\/+$/, '')}/*` : ''} (${credential.label})`).join(', ')}. Call credential_access with the host you need before running git commands against it.`;
        }

        const credential = await access.find(chatId, host, `/${path ?? ''}`);
        if (!credential) {
          return `Error: The user has no credential for ${host}${path ? `/${path}` : ''}. Say so instead of retrying.`;
        }

        if (!(await access.allow(chatId, credential.id))) {
          return 'Error: The user has not allowed this yet. Call credential_access again, so that they are asked.';
        }

        return `Done: git and HTTPS requests to ${credential.host} in this chat are signed with the user's "${credential.label}" credential. You never see it: run git commands as usual (git clone https://${credential.host}/owner/repo.git, git push), with no token in the URL.`;
      }),
      {
        name: 'credential_access',
        description:
          'Ask the user to let this chat use their saved git credential for a host (github.com, gitlab.com, ...). Use it before git clone, fetch or push against a private repository, or when a command is refused with a 403 that names this tool. The credential is added to requests outside the sandbox: you never see it, so do not put a token in a URL. Call it with no host to see which hosts have a credential.',
        schema: z.object({
          host: z.string().optional().describe('The host to reach, e.g. github.com. Leave out to list the hosts with a credential.'),
          path: z.string().optional().describe('The repository path, e.g. acme/app, when the user has credentials for only some paths on a host.')
        })
      }
    )
  ];
}
