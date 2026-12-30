/** The signed-in account fields safe to show in the window. */
export interface AccountIdentity {
  name?: string;
  email?: string;
  username?: string;
  id?: string;
}

/** Reject invalid values before showing an identity received from an authenticator or remote server. */
export function accountIdentity(value: unknown): AccountIdentity | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return undefined;
  }

  const source = value as Record<string, unknown>;
  const clean = (item: unknown, maxLength = 256) => {
    if (typeof item !== 'string') {
      return undefined;
    }

    const text = item.trim();

    return text && text.length <= maxLength && !/[\u0000-\u001f\u007f]/.test(text) ? text : undefined;
  };

  const result = { name: clean(source.name), email: clean(source.email), username: clean(source.username), id: clean(source.id, 289) };

  return Object.values(result).some(Boolean) ? result : undefined;
}
