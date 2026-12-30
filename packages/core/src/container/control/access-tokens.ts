// What a container carries to use a person's lent key (docs/container-contract.md, "Tokens for lent keys"). Every server derives the same
// key from the shared secret, so any of them can check a token, and none keeps one.
import { hkdfSync } from 'node:crypto';
import type { ModelLend } from '@mempengy/shared/model-lend';
import { EncryptJWT, jwtDecrypt, type JWTPayload } from 'jose';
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

/** A lend on its way from the server a window called to the one that holds the container. */
export interface PassedLend {
  ownerId: string;
  chatId: string;
  lend: ModelLend;
}

/** One use each, so that a token made for one is never taken for another. */
const LENT_KEY = 'lent-key';
const PASSED_LEND = 'passed-lend';

const isBinding = (payload: Partial<TokenBinding>) =>
  [payload.ownerId, payload.containerId, payload.chatId].every((part) => typeof part === 'string') && typeof payload.epoch === 'number';

const bindingOf = ({ ownerId, containerId, epoch, chatId }: TokenBinding): TokenBinding => ({ ownerId, containerId, epoch, chatId });

export class AccessTokens {
  private readonly sealing: Uint8Array;

  /** `secret` is the same on every server. */
  constructor(secret: string) {
    this.sealing = new Uint8Array(hkdfSync('sha256', secret, '', 'pengy container tokens: sealing', 32));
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
