// The `credential_access` tool in a container. The control plane holds the credentials and decides what a chat may use; the container
// asks, and shows the card a person answers.
import type { GitAccess } from '../../agent/tools/git-tools';
import { bestMatch, normalizeGitHost } from '../../git-credentials';
import type { ContainerData, ContainerGitCredential } from '../protocol';

export class ContainerGitAccess implements GitAccess {
  private known?: ContainerGitCredential[];
  /** What the control plane said yes to, by chat and credential. */
  private readonly allowed = new Set<string>();

  constructor(private readonly controlData: ContainerData) {}

  /** To be called at the start and whenever the user's credentials may have changed. */
  async refresh(): Promise<ContainerGitCredential[]> {
    this.known = await this.controlData.git.credentials();

    return this.known;
  }

  /** Whether the call would need the person's yes, as a plain answer, since the approval check cannot wait. */
  needsApproval(chatId: string, args: { host?: string; path?: string }): boolean {
    if (!this.known) {
      return true;
    }

    const credential = args.host ? bestMatch(this.known, normalizeGitHost(args.host), `/${args.path ?? ''}`) : null;

    return !!credential && !credential.isAutoApproved && !this.allowed.has(`${chatId} ${credential.id}`);
  }

  forget(chatId: string): void {
    for (const key of this.allowed) {
      if (key.startsWith(`${chatId} `)) {
        this.allowed.delete(key);
      }
    }
  }

  describe = () => this.refresh();

  find = async (_chatId: string, host: string, path: string) => bestMatch(await this.refresh(), normalizeGitHost(host), path);

  allow = async (chatId: string, credentialId: string): Promise<boolean> => {
    const isAllowed = await this.controlData.git.isAllowed(chatId, credentialId);
    if (isAllowed) {
      this.allowed.add(`${chatId} ${credentialId}`);
    } else {
      // So that the next call asks again.
      this.allowed.delete(`${chatId} ${credentialId}`);
    }

    return isAllowed;
  };
}
