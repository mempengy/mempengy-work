import { accountIdentity, type AccountIdentity } from '@mempengy/shared/account-identity';
import type { SessionRecord } from './state';

/** Only the authenticated user's public identity is sent to the window. */
export function sessionAccount(session: SessionRecord | undefined): AccountIdentity | undefined {
  const user = session?.user;
  if (!user) {
    return undefined;
  }

  return accountIdentity({ name: user.name, email: user.email, username: user.attributes?.username, id: user.id });
}
