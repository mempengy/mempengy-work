import type { GitOAuthFlowEvent } from '@mempengy/shared/ipc/settings';
import type { GitAccess } from '../agent/tools/git-tools';
import type { NetworkApprovals } from '../agent/network-approvals';
import { duplexPair } from 'node:stream';
import { createFeatureGitAuth, GitAuthService } from '../git-auth';
import { bestMatch, GitCredentials, normalizeGitHost, type GitCredential } from '../git-credentials';
import type { Cipher } from '../settings/secrets';
import { GitApprovals } from './approvals';
import { CertificateAuthority } from './ca';
import { DEFAULT_EGRESS_POLICY, GitEgress, type EgressPolicy } from './egress';
import { writeCaBundle, type EgressPort } from './port';

export interface GitServicesOptions {
  db: ConstructorParameters<typeof GitCredentials>[0];
  cipher: Cipher;
  /** Where the egress authority's key is kept: private to the server, never in a folder commands can read. */
  authorityFolder: string;
  /** Where commands on this machine find the CA bundle. */
  bundleFolder: string;
  policy?: EgressPolicy;
  /** Whose chat this is, when known. */
  ownerOfChat(chatId: string): string | undefined;
  openExternal?: (ownerId: string, url: string) => void;
  pushFlowEvent?: (ownerId: string, event: GitOAuthFlowEvent) => void;
  pushChanged?: (ownerId: string) => void;
}

/** What the server needs for a person's git credentials, in one piece: the credentials, which chat may use them, and the way they are used. */
export class GitServices {
  readonly credentials: GitCredentials;
  readonly auth: GitAuthService;
  readonly approvals = new GitApprovals();
  readonly policy: EgressPolicy;
  /** For commands that run on this machine, where there is no channel. */
  readonly localPort: EgressPort;
  private readonly snapshots = new Map<string, GitCredential[]>();
  private isRunning: (chatId: string) => boolean = () => false;
  private hasAny = false;
  private authority?: Promise<CertificateAuthority>;
  private bundle?: string;
  private readonly egress: GitEgress;

  constructor(private readonly options: GitServicesOptions) {
    this.policy = options.policy ?? DEFAULT_EGRESS_POLICY;
    this.credentials = new GitCredentials(options.db, options.cipher);
    this.auth = new GitAuthService({
      credentials: this.credentials,
      policy: this.policy,
      openExternal: options.openExternal ?? (() => undefined),
      pushFlowEvent: options.pushFlowEvent ?? (() => undefined),
      pushChanged: options.pushChanged ?? (() => undefined),
      changed: (ownerId) => this.changed(ownerId)
    });
    const authority = () => this.authorityOnce();
    // The egress and the handler use the authority only when a connection arrives, so it is made when first needed.
    this.egress = new GitEgress({
      credentials: this.credentials,
      authority: {
        leafFor: async (host: string) => {
          const opened = await authority();

          return opened.leafFor(host);
        }
      },
      approvals: this.approvals,
      policy: this.policy,
      ownsChat: (chatId, ownerId) => options.ownerOfChat(chatId) === ownerId,
      isRunning: (chatId) => this.isRunning(chatId),
      record: (use) => void this.credentials.recordUse(use)
    });
    this.localPort = {
      isActive: () => this.hasAny && this.policy.allowUserCredentials,
      caBundlePath: () => this.bundle,
      open: async ({ chatId, host, port }) => {
        const ownerId = options.ownerOfChat(chatId);
        if (!ownerId || (await this.egress.refusal({ ownerId, chatId, host, port }))) {
          return null;
        }

        const [mine, served] = duplexPair();
        void this.egress.serve({ ownerId, chatId, host, port }, served);

        return mine;
      }
    };
    void this.refresh();
  }

  private authorityOnce(): Promise<CertificateAuthority> {
    this.authority ??= CertificateAuthority.open(this.options.authorityFolder);

    return this.authority;
  }

  /** A person's credentials changed: what was known about them is dropped, and whoever routes by them looks again. */
  async changed(ownerId: string, onChange?: (ownerId: string) => void): Promise<void> {
    this.snapshots.delete(ownerId);
    await this.refresh();
    (onChange ?? this.onChange)?.(ownerId);
  }

  /** Told when a person's credentials change, so computers that route by them are told again. */
  onChange?: (ownerId: string) => void;

  /**
   * Whether the `credential_access` call would need the person's yes, as a plain answer, since the approval check cannot wait. Asks when it does
   * not know yet; a call about a host with no credential asks nothing, since the tool will say there is none.
   */
  needsApproval(chatId: string, args: { host?: string; path?: string }): boolean {
    const ownerId = this.options.ownerOfChat(chatId);
    const known = ownerId ? this.snapshots.get(ownerId) : undefined;
    if (!ownerId || !known) {
      if (ownerId) {
        void this.credentials.list(ownerId).then((list) => this.snapshots.set(ownerId, list));
      }

      return true;
    }

    const credential = args.host ? bestMatch(known, args.host, `/${args.path ?? ''}`) : null;

    return !!credential && this.policy.requireApproval && !credential.isAutoApproved && !this.approvals.isAllowed(chatId, credential.id);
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

    return {
      describe: async (chatId) => {
        const list = await this.credentials.list(ownerOf(chatId));
        this.snapshots.set(ownerOf(chatId), list);

        return list;
      },
      allow: (chatId, credentialId) => this.approvals.allow(chatId, credentialId),
      find: async (chatId, host, path) => {
        const list = await this.credentials.list(ownerOf(chatId));
        this.snapshots.set(ownerOf(chatId), list);

        return bestMatch(list, normalizeGitHost(host), path);
      }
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

  /** Owner-scoped git auth facade exposed to features via `FeatureContext.gitAuth`. */
  featureAuth(ownerId: string) {
    return createFeatureGitAuth(ownerId, this.credentials, this.auth, () => this.options.pushChanged?.(ownerId));
  }

  /** Looks again at whether anyone has a credential, and makes the CA bundle commands on this machine trust. Call after any change. */
  async refresh(): Promise<void> {
    try {
      this.hasAny = await this.credentials.hasAny();
      if (this.hasAny) {
        const authority = await this.authorityOnce();
        this.bundle = writeCaBundle(this.options.bundleFolder, authority.certificatePem);
      }
    } catch {
      this.hasAny = false;
    }
  }
}
