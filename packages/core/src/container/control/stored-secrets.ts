// The stored keys and sign-ins, as the control plane reaches them: one is read, and replaced only if it is still the one that was
// read. Each is a row of its own in the user's documents, so a replacement writes that row and no other.
import type { ModelProvider } from '../../agent/providers/types';
import { isDeepStrictEqual } from 'node:util';
import type { Cipher, ProviderCredential } from '../../settings';
import type { UserDocuments } from './documents';
import { RowOAuthStore } from './row-oauth-store';
import { openSettings } from './user-settings';
import type { TextFiles } from '../../json-file';

/** What a connector's sign-in left: the client it registered and its tokens, in the protocol's own shapes. */
export interface ConnectorSignIn {
  clientInfo?: unknown;
  tokens?: unknown;
}

export interface StoredSecrets {
  providerCredential(ownerId: string, providerId: string): Promise<ProviderCredential | undefined>;
  /** True when it was still `expected` and is `next` now. */
  replaceProviderCredential(ownerId: string, providerId: string, expected: ProviderCredential, next: ProviderCredential): Promise<boolean>;
  connectorSignIn(ownerId: string, name: string): Promise<ConnectorSignIn | undefined>;
  replaceConnectorSignIn(ownerId: string, name: string, expected: ConnectorSignIn, next: ConnectorSignIn): Promise<boolean>;
}

/** A connector's sign-in as it is kept, or nothing when there is none. */
function signInOf(files: TextFiles, cipher: Cipher, name: string): ConnectorSignIn | undefined {
  const signIn = new RowOAuthStore(files, cipher).get(name);

  return Object.keys(signIn).length ? signIn : undefined;
}

export function createStoredSecrets(documents: UserDocuments, cipher: Cipher, contributed: readonly ModelProvider[] = []): StoredSecrets {
  return {
    async providerCredential(ownerId, providerId) {
      return openSettings(await documents.read(ownerId), cipher).getCredential(providerId);
    },

    replaceProviderCredential(ownerId, providerId, expected, next) {
      return documents.update(ownerId, (files) => {
        const settings = openSettings(files, cipher, contributed);
        if (!isDeepStrictEqual(settings.getCredential(providerId), expected)) {
          return false;
        }

        settings.setCredential(providerId, next);

        return true;
      });
    },

    async connectorSignIn(ownerId, name) {
      return signInOf(await documents.read(ownerId), cipher, name);
    },

    replaceConnectorSignIn(ownerId, name, expected, next) {
      return documents.update(ownerId, (files) => {
        if (!isDeepStrictEqual(signInOf(files, cipher, name), expected)) {
          return false;
        }

        const signIns = new RowOAuthStore(files, cipher);
        signIns.clear(name);
        signIns.set(name, next);

        return true;
      });
    }
  };
}
