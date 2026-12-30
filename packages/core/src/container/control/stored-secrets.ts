// The stored keys and sign-ins, as the control plane reaches them: one is read, and replaced only if it is still the one that was
// read. Each is a row of its own in `user_documents`, so a replacement reads and writes only that row.
import type { ModelProvider } from '../../agent/providers/types';
import { isDeepStrictEqual } from 'node:util';
import type { Cipher, ProviderCredential } from '../../settings';
import type { UserDocuments } from './documents';
import { mutateUserSettings, openSettingsFromRows } from './user-settings';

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

const isNonEmptySignIn = (signIn: ConnectorSignIn | undefined): signIn is ConnectorSignIn => !!signIn && Object.keys(signIn).length > 0;

export function createStoredSecrets(documents: UserDocuments, cipher: Cipher, contributed: readonly ModelProvider[] = []): StoredSecrets {
  return {
    async providerCredential(ownerId, providerId) {
      return openSettingsFromRows(await documents.rows(ownerId), cipher).getCredential(providerId);
    },

    replaceProviderCredential(ownerId, providerId, expected, next) {
      return mutateUserSettings({ documents, ownerId, cipher, contributed }, (settings) => {
        if (!isDeepStrictEqual(settings.getCredential(providerId), expected)) {
          return false;
        }

        settings.setCredential(providerId, next);

        return true;
      });
    },

    async connectorSignIn(ownerId, name) {
      const signIn = await documents.getField<ConnectorSignIn>(ownerId, 'mcp-oauth.json', name);

      return isNonEmptySignIn(signIn) ? signIn : undefined;
    },

    replaceConnectorSignIn(ownerId, name, expected, next) {
      return documents.updateField<ConnectorSignIn, boolean>(ownerId, 'mcp-oauth.json', name, (current) => {
        const existing = isNonEmptySignIn(current) ? current : undefined;
        if (!isDeepStrictEqual(existing, expected)) {
          return { result: false };
        }

        return { next, result: true };
      });
    }
  };
}
