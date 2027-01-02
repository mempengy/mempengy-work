import type { GitOAuthFlowEvent } from '@mempengy/shared/git-hosting/types';
import type { GitAccess } from '../agent/tools/git-tools';
import type { NetworkApprovals } from '../agent/network-approvals';
import { duplexPair } from 'node:stream';
import { bestMatch } from '../git-match';
import type { GitAccountInfo } from '@mempengy/shared/git-hosting/types';
import { createFeatureGitHosting, type FeatureGitHosting, type GitCommandEnv } from '../git-hosting/feature-port';
import type { GitHosting } from '../git-hosting/hosting';
import { GitApprovals } from './approvals';
import { CertificateAuthority } from './ca';
import { GitEgress } from './egress';
import { writeCaBundle, type EgressPort } from './port';

export interface GitServicesOptions {
  hosting: GitHosting;
  /** Where the egress authority's key is kept: private to the server, never in a folder commands can read. */
  authorityFolder: string;
  /** Where commands on this machine find the CA bundle. */
  bundleFolder: string;
  /** Whose chat this is, when known. */
  ownerOfChat(chatId: string): string | undefined;
  /** The environment for the core's own git commands for a person, through the proxy. */
  serviceEnv?(ownerId: string): Promise<GitCommandEnv>;
  openExternal?: (ownerId: string, url: string) => void;
  pushFlowEvent?: (ownerId: string, event: GitOAuthFlowEvent) => void;
  pushChanged?: (ownerId: string) => void;
}

const NO_ENV: GitCommandEnv = { env: {}, release: () => undefined };

/** What the server needs for a person's git accounts, in one piece: the accounts, which chat may use them, and the way they are used. */
export class GitServices {
  readonly hosting: GitHosting;
  readonly approvals = new GitApprovals();
  /** For commands that run on this machine, where there is no channel. */
  readonly localPort: EgressPort;
  private readonly snapshots = new Map<string, GitAccountInfo[]>();
  private isRunning: (chatId: string) => boolean = () => false;
  private hasAny = false;
  private authority?: Promise<CertificateAuthority>;
  private bundle?: string;
  private readonly egress: GitEgress;

  constructor(private readonly options: GitServicesOptions) {
    this.hosting = options.hosting;
    this.hosting.listen({
      openExternal: (ownerId, url) => options.openExternal?.(ownerId, url),
      flowEvent: (ownerId, event) => options.pushFlowEvent?.(ownerId, event),
      changed: (ownerId) => this.changed(ownerId)
    });
    const authority = () => this.authorityOnce();
    // The egress and the handler use the authority only when a connection arrives, so it is made when first needed.
    this.egress = new GitEgress({
      accounts: this.hosting,
      authority: {
        leafFor: async (host: string) => {
          const opened = await authority();

          return opened.leafFor(host);
        }
      },
      approvals: this.approvals,
      policy: this.hosting.policy,
      ownsChat: (chatId, ownerId) => options.ownerOfChat(chatId) === ownerId,
      isRunning: (chatId) => this.isRunning(chatId),
      record: (use) => void this.hosting.recordUse(use)
    });
    this.localPort = {
      isActive: () => this.hasAny && this.hosting.policy.allowUserCredentials,
      caBundlePath: () => this.bundle,
      open: async ({ scope, host, port }) => {
        const ownerId = scope.kind === 'chat' ? options.ownerOfChat(scope.chatId) : scope.ownerId;
        const request = { ownerId: ownerId ?? '', chatId: scope.kind === 'chat' ? scope.chatId : null, host, port };
        if (!ownerId || (await this.egress.refusal(request))) {
          return null;
        }

        const [mine, served] = duplexPair();
        void this.egress.serve(request, served);

        return mine;
      }
    };
    void this.refresh();
  }

  private authorityOnce(): Promise<CertificateAuthority> {
    this.authority ??= CertificateAuthority.open(this.options.authorityFolder);

    return this.authority;
  }

  /** A person's accounts changed: what was known about them is dropped, the windows are told, and whoever routes by them looks again. */
  async changed(ownerId: string): Promise<void> {
    this.snapshots.delete(ownerId);
    await this.refresh();
    this.options.pushChanged?.(ownerId);
    this.onChange?.(ownerId);
  }

  /** Told when a person's accounts change, so computers that route by them are told again. */
  onChange?: (ownerId: string) => void;

  /**
   * Whether the `credential_access` call would need the person's yes, as a plain answer, since the approval check cannot wait. Asks when it does
   * not know yet; a call about a host with no account asks nothing, since the tool will say there is none.
   */
  needsApproval(chatId: string, args: { host?: string; path?: string }): boolean {
    const ownerId = this.options.ownerOfChat(chatId);
    const known = ownerId ? this.snapshots.get(ownerId) : undefined;
    if (!ownerId || !known) {
      if (ownerId) {
        void this.hosting.list(ownerId).then((list) => this.snapshots.set(ownerId, list));
      }

      return true;
    }

    const account = args.host ? bestMatch(known, args.host, `/${args.path ?? ''}`) : null;

    return !!account && this.hosting.policy.requireApproval && !account.isAutoApproved && !this.approvals.isAllowed(chatId, account.id);
  }

  /** What the `credential_access` tool uses, and what asks the person before it runs. */
  access(): GitAccess {
    const ownerOf = (chatId: string) => {
      const ownerId = this.options.ownerOfChat(chatId);
      if (!ownerId) {
        throw new Error('This chat has no owner.');
      }

      return ownerId;
    };
    const listFor = async (chatId: string) => {
      const list = await this.hosting.list(ownerOf(chatId));
      this.snapshots.set(ownerOf(chatId), list);

      return list;
    };

    return {
      describe: (chatId) => listFor(chatId),
      allow: (chatId, accountId) => this.approvals.allow(chatId, accountId),
      find: async (chatId, host, path) => bestMatch(await listFor(chatId), host.toLowerCase(), path)
    };
  }

  /** Lets the permission check ask about `credential_access`, and drops a chat's approvals when it is deleted. */
  attachTo(approvals: NetworkApprovals): void {
    approvals.bindGit({ needsApproval: (chatId, args) => this.needsApproval(chatId, args), forget: (chatId) => this.approvals.forget(chatId) });
  }

  /** The runs of this server, once they exist. */
  bind(parts: { isRunning(chatId: string): boolean }): void {
    this.isRunning = parts.isRunning;
  }

  /** What a person's features are given of git hosting (`FeatureContext.gitHosting`). */
  featurePort(ownerId: string): FeatureGitHosting {
    return createFeatureGitHosting(this.hosting.sourceFor(ownerId, () => this.options.serviceEnv?.(ownerId) ?? Promise.resolve(NO_ENV)));
  }

  /** Looks again at whether anyone has an account, and makes the CA bundle commands on this machine trust. Call after any change. */
  async refresh(): Promise<void> {
    try {
      this.hasAny = await this.hosting.hasAny();
      if (this.hasAny) {
        const authority = await this.authorityOnce();
        this.bundle = writeCaBundle(this.options.bundleFolder, authority.certificatePem);
      }
    } catch {
      this.hasAny = false;
    }
  }
}
