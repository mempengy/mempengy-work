// What a container carries to use a person's lent key or an approved git credential (docs/container-contract.md, "Tokens for lent keys
// and git approvals"). Every server derives the same keys from the shared secret, so any of them can check a token, and none keeps one.
import { hkdfSync } from 'node:crypto';
import type { ModelLend } from '@mempengy/shared/model-lend';
import { EncryptJWT, jwtDecrypt, jwtVerify, SignJWT, type JWTPayload } from 'jose';
import type { ContainerIdentity } from './leases';

/** What a token is good for: the chat it was given for, in one container. */
export interface TokenBinding extends ContainerIdentity {
  chatId: string;
}

export interface LentKeyToken extends TokenBinding {
  providerId: string;
  key: string;
  kind: ModelLend['kind'];
}

export interface GitApprovalToken extends TokenBinding {
  credentialId: string;
}

/** A lend on its way from the server a window called to the one that holds the container. */
export interface PassedLend {
  ownerId: string;
  chatId: string;
  lend: ModelLend;
}

/** One use each, so that a token made for one is never taken for another. */
const LENT_KEY = 'lent-key';
const PASSED_LEND = 'passed-lend';
const GIT_APPROVAL = 'git-approval';

const isBinding = (payload: Partial<TokenBinding>) =>
  [payload.ownerId, payload.containerId, payload.chatId].every((part) => typeof part === 'string') && typeof payload.epoch === 'number';

const bindingOf = ({ ownerId, containerId, epoch, chatId }: TokenBinding): TokenBinding => ({ ownerId, containerId, epoch, chatId });

export class AccessTokens {
  private readonly sealing: Uint8Array;
  private readonly signing: Uint8Array;

  /** `secret` is the same on every server. */
  constructor(secret: string) {
    const derive = (use: string) => new Uint8Array(hkdfSync('sha256', secret, '', `pengy container tokens: ${use}`, 32));
    this.sealing = derive('sealing');
    this.signing = derive('signing');
  }

  /** Encrypted: the container carries the key and cannot read it. */
  sealLentKey(binding: TokenBinding, { providerId, key, kind }: Pick<LentKeyToken, 'providerId' | 'key' | 'kind'>): Promise<string> {
    return this.seal(LENT_KEY, { ...bindingOf(binding), providerId, key, kind });
  }

  async openLentKey(token: string): Promise<LentKeyToken | undefined> {
    const payload = await this.open<LentKeyToken>(LENT_KEY, token);

    return payload && isBinding(payload) ? payload : undefined;
  }

  sealLend(passed: PassedLend): Promise<string> {
    return this.seal(PASSED_LEND, { ...passed });
  }

  openLend(token: string): Promise<PassedLend | undefined> {
    return this.open<PassedLend>(PASSED_LEND, token);
  }

  /** Signed only: it says who approved what, and holds no credential. */
  signGitApproval(binding: TokenBinding, credentialId: string): Promise<string> {
    return new SignJWT({ ...bindingOf(binding), credentialId }).setProtectedHeader({ alg: 'HS256' }).setAudience(GIT_APPROVAL).sign(this.signing);
  }

  async readGitApproval(token: string): Promise<GitApprovalToken | undefined> {
    try {
      const { payload } = await jwtVerify<GitApprovalToken>(token, this.signing, { algorithms: ['HS256'], audience: GIT_APPROVAL });

      return isBinding(payload) && typeof payload.credentialId === 'string' ? payload : undefined;
    } catch {
      return undefined;
    }
  }

  private seal(use: string, payload: JWTPayload): Promise<string> {
    return new EncryptJWT(payload).setProtectedHeader({ alg: 'dir', enc: 'A256GCM' }).setAudience(use).encrypt(this.sealing);
  }

  private async open<Payload>(use: string, token: string): Promise<Payload | undefined> {
    try {
      const { payload } = await jwtDecrypt<Payload>(token, this.sealing, {
        audience: use,
        keyManagementAlgorithms: ['dir'],
        contentEncryptionAlgorithms: ['A256GCM']
      });

      return payload;
    } catch {
      return undefined;
    }
  }
}
