import { debugKeySharing } from '../debug-key-sharing';
import { lentProviderOf, type ModelLend } from '@mempengy/shared/model-lend';

export interface LocalKey {
  key: string;
  kind: 'apiKey' | 'oauth';
}

/** The model a person chose on a cloud from a provider they lent a key to. */
interface Choice {
  providerId: string;
  model: string;
  variant?: string;
}

/** The part of a cloud's settings the choice shows in. Anything else a cloud returns is left alone. */
interface ChosenSettings {
  activeModel: string;
  activeVariants: Record<string, string>;
  orchestrator: { isOn: boolean };
  models: unknown[];
}

const isSettings = (value: unknown): value is ChosenSettings =>
  typeof value === 'object' && value !== null && 'activeModel' in value && 'models' in value && Array.isArray((value as { models: unknown }).models);

/**
 * Lends a person's provider key to a cloud one call at a time. A cloud keeps no key: it learns the models a key offers (`offer`), and
 * each call that makes it use a model carries the key, read from the local settings just then, which it holds until the chat's turn
 * ends. What this keeps is only which provider was offered and which model was chosen, since the cloud does not keep that either.
 */
export class KeyLender {
  private readonly offered = new Map<string, string>();
  private readonly choices = new Map<string, Choice>();
  private readonly offering = new Map<string, Promise<void>>();

  constructor(
    private readonly offer: (placeId: string, key: string, providerId: string, kind: 'apiKey' | 'oauth') => Promise<void>,
    private readonly readLocalKey: (providerId: string) => LocalKey | undefined
  ) {}

  /** The cloud was shown a provider's models, so the picker lists them. */
  noteOffered(placeId: string, providerId: string): void {
    this.offered.set(placeId, providerId);
  }

  /** A model the person chose on that cloud: kept if it comes from a lent provider, forgotten if it does not. */
  noteSelection(placeId: string, model: unknown, variant?: string): void {
    const providerId = lentProviderOf(model);
    if (!providerId || typeof model !== 'string') {
      this.choices.delete(placeId);

      return;
    }

    const previous = this.choices.get(placeId);
    const kept = previous?.model === model ? previous.variant : undefined;
    this.choices.set(placeId, { providerId, model, variant: variant === undefined ? kept : variant || undefined });
  }

  /** A variant chosen for a model: kept only if it is the model the person chose from a lent provider. */
  noteVariant(placeId: string, model: unknown, variant: string): void {
    const choice = this.choices.get(placeId);
    if (choice && choice.model === model) {
      choice.variant = variant || undefined;
    }
  }

  forget(placeId: string): void {
    this.offered.delete(placeId);
    this.choices.delete(placeId);
    this.offering.delete(placeId);
  }

  /**
   * The key and model a call that makes the cloud use a model carries: none when the person chose no lent model for that cloud. Throws,
   * so the call never goes, when they did but the key is no longer on this computer: the cloud would otherwise run the chat on a model
   * they did not choose.
   */
  lendFor(placeId: string): ModelLend | undefined {
    const choice = this.choices.get(placeId);
    if (!choice) {
      return undefined;
    }

    const local = this.readLocalKey(choice.providerId);
    if (!local) {
      debugKeySharing("call held back: the chosen model's key is not on this computer", { place: placeId, provider: choice.providerId });

      throw new Error(`Your ${choice.providerId} key is not on this computer. Add it in Settings, or choose another model.`);
    }

    return { providerId: choice.providerId, key: local.key, kind: local.kind, model: choice.model, ...(choice.variant ? { variant: choice.variant } : {}) };
  }

  /** The cloud's settings as this person sees them: the lent model they chose is the active one, since the cloud does not know it. */
  apply<Value>(placeId: string, settings: Value): Value {
    const choice = this.choices.get(placeId);
    if (!choice || !isSettings(settings)) {
      return settings;
    }

    return {
      ...settings,
      activeModel: choice.model,
      activeVariants: choice.variant ? { ...settings.activeVariants, [choice.model]: choice.variant } : settings.activeVariants,
      orchestrator: { ...settings.orchestrator, isOn: false }
    };
  }

  /** Shows the cloud the provider's models again, from the local key: it forgets them when it restarts or the connection drops. Never throws. */
  offerAgain(placeId: string): Promise<void> {
    const providerId = this.offered.get(placeId);
    if (!providerId) {
      return Promise.resolve();
    }

    const running = this.offering.get(placeId);
    if (running) {
      return running;
    }

    const work = this.offerNow(placeId, providerId).finally(() => this.offering.delete(placeId));
    this.offering.set(placeId, work);

    return work;
  }

  private async offerNow(placeId: string, providerId: string): Promise<void> {
    const local = this.readLocalKey(providerId);
    if (!local) {
      debugKeySharing('models not offered again: this computer holds no such key', { place: placeId, provider: providerId });

      return;
    }

    try {
      await this.offer(placeId, local.key, providerId, local.kind);
      debugKeySharing('models offered again', { place: placeId, provider: providerId });
    } catch (e) {
      debugKeySharing('offering models again failed', { place: placeId, provider: providerId, reason: e instanceof Error ? e.message : 'unknown' });
    }
  }
}
