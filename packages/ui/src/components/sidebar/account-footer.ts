import type { AccountIdentity } from '@mempengy/shared/account-identity';

/** The account subtitle prefers the address a person recognizes, then the configured username and stable ID. */
export function accountSubtitle(account: AccountIdentity | undefined): string | undefined {
  return [account?.email, account?.username, account?.id].find((value) => !!value?.trim());
}

/** Initials are only taken from a user name, never from a server name. */
export function accountInitials(name: string | undefined): string | undefined {
  const words = name?.trim().split(/\s+/).filter(Boolean) ?? [];
  if (!words.length) {
    return undefined;
  }

  const first = Array.from(words[0])[0];
  const last = words.length > 1 ? Array.from(words[words.length - 1])[0] : '';

  return `${first}${last}`.toLocaleUpperCase();
}
