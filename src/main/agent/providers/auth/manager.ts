import type { ProviderAuthState } from '../../../../shared/ipc'
import type { Settings } from '../../../settings'
import type { ProviderRegistry } from '../registry'
import { DeviceAuthError, isSafeAuthUrl, pollDeviceToken, startDeviceAuth, type DeviceAuthorization, type PollOptions } from './device-code'

interface ActiveFlow {
  state: ProviderAuthState
  auth: DeviceAuthorization
  abort: AbortController
}

export interface ProviderAuthManagerOptions {
  fetch?: typeof fetch
  openExternal?: (url: string) => void
  pollOptions?: Omit<PollOptions, 'fetch' | 'signal'>
}

/**
 * Coordinates interactive provider sign-in flows (currently OAuth device-code)
 * across main process and renderer. Keeps one active flow per provider,
 * pushes live state transitions to listeners, and persists tokens via Settings.
 */
export class ProviderAuthManager {
  private readonly active = new Map<string, ActiveFlow>()
  private readonly listeners = new Set<(state: ProviderAuthState) => void>()
  private readonly fetchFn: typeof fetch
  private readonly openExternal?: (url: string) => void
  private readonly pollOptions?: Omit<PollOptions, 'fetch' | 'signal'>

  constructor(
    private readonly settings: Settings,
    private readonly providers: ProviderRegistry,
    opts: ProviderAuthManagerOptions = {}
  ) {
    this.fetchFn = opts.fetch ?? fetch
    this.openExternal = opts.openExternal
    this.pollOptions = opts.pollOptions
  }

  onStateChange(listener: (state: ProviderAuthState) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  private emit(state: ProviderAuthState) {
    for (const fn of this.listeners) fn(state)
  }

  getState(providerId: string): ProviderAuthState {
    return this.active.get(providerId)?.state ?? { providerId, status: 'idle' }
  }

  /** Initiates a device-code sign-in flow and begins polling in the background. */
  async startDeviceAuth(providerId: string): Promise<ProviderAuthState> {
    const provider = this.providers.get(providerId)
    if (!provider?.deviceCodeFlow) {
      throw new Error(`Provider "${providerId}" does not support device-code sign-in.`)
    }
    this.cancel(providerId)

    const cfg = provider.deviceCodeFlow
    const auth = await startDeviceAuth(cfg, this.fetchFn)
    const abort = new AbortController()
    const pending: ProviderAuthState = {
      providerId,
      status: 'pending',
      userCode: auth.userCode,
      verificationUri: auth.verificationUri,
      ...(auth.verificationUriComplete ? { verificationUriComplete: auth.verificationUriComplete } : {}),
      expiresAt: auth.expiresAt
    }

    const flow: ActiveFlow = { state: pending, auth, abort }
    this.active.set(providerId, flow)
    this.emit(pending)

    void pollDeviceToken(cfg, auth, { ...this.pollOptions, fetch: this.fetchFn, signal: abort.signal })
      .then(async (tokens) => {
        if (this.active.get(providerId) !== flow) return
        this.settings.setCredential(providerId, {
          kind: 'oauth',
          accessToken: tokens.accessToken,
          ...(tokens.refreshToken ? { refreshToken: tokens.refreshToken } : {}),
          ...(tokens.expiresAt !== undefined ? { expiresAt: tokens.expiresAt } : {}),
          ...(tokens.scope ? { scope: tokens.scope } : {}),
          ...(tokens.account ? { account: tokens.account } : {})
        })
        this.providers.clearUsageCache(providerId)
        try {
          const entries = await this.providers.listModels(providerId, { apiKey: tokens.accessToken })
          this.settings.setProviderModels(providerId, entries)
        } catch {
          /* credential is saved; model list will retry on next launch */
        }
        void this.providers.getUsageLimits(providerId, { force: true })
        this.active.delete(providerId)
        this.emit({ providerId, status: 'authorized' })
      })
      .catch((err) => {
        if (this.active.get(providerId) !== flow) return
        this.active.delete(providerId)
        if (err instanceof DeviceAuthError && err.code === 'cancelled') {
          this.emit({ providerId, status: 'idle' })
          return
        }
        this.emit({ providerId, status: 'error', message: err instanceof Error ? err.message : String(err) })
      })

    return pending
  }

  /** Opens the pending verification URL in the user's browser after verifying it uses https:. */
  openAuthUrl(providerId: string) {
    const flow = this.active.get(providerId)
    if (!flow) return
    const target = flow.auth.verificationUriComplete ?? flow.auth.verificationUri
    if (!isSafeAuthUrl(target)) {
      throw new Error('Refusing to open an unsafe sign-in URL.')
    }
    this.openExternal?.(target)
  }

  /** Cancels an active sign-in flow for one provider (or all when omitted). */
  cancel(providerId?: string) {
    if (providerId) {
      const flow = this.active.get(providerId)
      if (!flow) return
      this.active.delete(providerId)
      flow.abort.abort()
      this.emit({ providerId, status: 'idle' })
      return
    }
    for (const [id, flow] of this.active) {
      this.active.delete(id)
      flow.abort.abort()
      this.emit({ providerId: id, status: 'idle' })
    }
  }
}
