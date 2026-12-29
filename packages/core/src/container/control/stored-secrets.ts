// The stored keys and sign-ins, as the control plane reaches them: one is read, and replaced only if it is still the one that was
// read. How they are kept is behind these four calls.
import { isDeepStrictEqual } from 'node:util';
import type { Cipher, ProviderCredential } from '../../settings';
import { DOCUMENTS_DIR, type UserDocuments } from './documents';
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

const SIGN_INS = `${DOCUMENTS_DIR}/mcp-oauth.json`;

function readSignIns(files: TextFiles, cipher: Cipher): Record<string, ConnectorSignIn> {
  const sealed = files.read(SIGN_INS);
  if (!sealed) {
    return {};
  }

  try {
    return JSON.parse(cipher.decrypt(sealed)) as Record<string, ConnectorSignIn>;
  } catch {
    return {};
  }
}

const signInOf = (files: TextFiles, cipher: Cipher, name: string) => {
  const signIns = readSignIns(files, cipher);

  return Object.hasOwn(signIns, name) ? signIns[name] : undefined;
};

export function createStoredSecrets(documents: UserDocuments, cipher: Cipher): StoredSecrets {
  return {
    async providerCredential(ownerId, providerId) {
      return openSettings(await documents.read(ownerId), cipher).getCredential(providerId);
    },

    replaceProviderCredential(ownerId, providerId, expected, next) {
      return documents.update(ownerId, (files) => {
        const settings = openSettings(files, cipher);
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

        files.write(SIGN_INS, cipher.encrypt(JSON.stringify({ ...readSignIns(files, cipher), [name]: next })));

        return true;
      });
    }
  };
}
