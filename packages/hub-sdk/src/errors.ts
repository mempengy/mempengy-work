/** Base class for failures a module reports on purpose. Messages must be safe to show to users and administrators. */
export class ModuleError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = new.target.name;
  }
}

/** The module could not be found, imported or accepted by the loader. */
export class ModuleLoadError extends ModuleError {}

/** The administrator's `options` for a module are wrong. Throw this from a factory so the server fails at startup. */
export class ModuleConfigError extends ModuleError {}

/** A `{identity.x}` template could not be rendered safely. */
export class TemplateError extends ModuleError {}

/**
 * Typed authenticator failures. The server picks the wording, so the message never needs to say more than the kind.
 * `denied`: valid sign-in, not allowed. `invalid`: wrong or tampered. `unavailable`: the identity provider could not be reached.
 * `expired`: the proof is too old.
 */
export type AuthFailureKind = 'denied' | 'invalid' | 'unavailable' | 'expired';

export class AuthenticationError extends ModuleError {
  constructor(
    readonly kind: AuthFailureKind,
    message: string = kind,
    options?: { cause?: unknown }
  ) {
    super(message, options);
  }
}

/** Typed provisioner failures, so the UI can say something friendly and the server can retry or queue. */
export type ProvisionFailureKind = 'capacity' | 'quota' | 'image' | 'timeout' | 'invalidIdentity';

export class ProvisionError extends ModuleError {
  constructor(
    readonly kind: ProvisionFailureKind,
    message: string = kind,
    options?: { cause?: unknown }
  ) {
    super(message, options);
  }
}
