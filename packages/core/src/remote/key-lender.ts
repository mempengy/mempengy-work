import { debugKeySharing } from '../debug-key-sharing';
import type { ModelEntry } from '@mempengy/shared/ipc';
import { LENT_PROVIDER_PREFIX, lentProviderOf, type ModelLend } from '@mempengy/shared/model-lend';
import type { ProviderMeta } from '@mempengy/shared/provider';
import type { ProviderModelEntry } from '../agent/providers/types';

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
  providers: ProviderMeta[];
  models: ModelEntry[];
}

/** A provider a person lent to a cloud, as the picker shows it, with the models it offers. */
interface Offer {
  provider: ProviderMeta;
  models: ModelEntry[];
}

const isSettings = (value: unknown): value is ChosenSettings =>
  typeof value === 'object' &&
  value !== null &&
  'activeModel' in value &&
  'models' in value &&
  Array.isArray(value.models) &&
  'providers' in value &&
  Array.isArray(value.providers);

function capabilitiesOf(entry: ModelEntry | undefined): Pick<ModelLend, 'modalities' | 'contextWindow'> {
  if (!entry) {
    return {};
  }

  const result: Pick<ModelLend, 'modalities' | 'contextWindow'> = {};
  if (entry.modalities) {
    result.modalities = { input: [...entry.modalities.input], ...(entry.modalities.output ? { output: [...entry.modalities.output] } : {}) };
  } else if (entry.vision !== undefined) {
    result.modalities = { input: entry.vision ? ['text', 'image'] : ['text'] };
  }

  if (entry.contextWindow && Number.isInteger(entry.contextWindow) && entry.contextWindow > 0) {
    result.contextWindow = entry.contextWindow;
  }

  return result;
}

/**
 * Lends a person's provider key to a cloud one call at a time. A cloud keeps no key and no list of models: this lists the provider's models
 * and shows them in the picker, and each call that makes the cloud use a model carries the key, read from the local settings just then,
 * which the cloud holds until the chat's turn ends. What this keeps is which provider was lent, its models and which was chosen.
 */
export class KeyLender {
  private readonly offered = new Map<string, Offer>();
  private readonly choices = new Map<string, Choice>();

  constructor(private readonly readLocalKey: (providerId: string) => LocalKey | undefined) {}

  /** A provider was lent to a cloud, and these are the models it offers: the picker for that cloud lists them. */
  noteOffered(placeId: string, source: ProviderMeta, models: ProviderModelEntry[]): void {
    const providerId = `${LENT_PROVIDER_PREFIX}${source.id}`;
    this.offered.set(placeId, {
      provider: { ...source, id: providerId, source: 'byok', supportsUsageLimits: false },
      models: models.map((model) => ({ ...model, provider: providerId, source: 'byok' as const }))
    });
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

    const offered = this.offered.get(placeId)?.models.find((entry) => `${entry.provider}:${entry.id}` === choice.model);

    return {
      providerId: choice.providerId,
      key: local.key,
      kind: local.kind,
      model: choice.model,
      ...(choice.variant ? { variant: choice.variant } : {}),
      ...capabilitiesOf(offered)
    };
  }

  /**
   * The cloud's settings as this person sees them: the provider they lent and its models are in the picker, and the lent model they chose
   * is the active one, since the cloud knows neither.
   */
  apply<Value>(placeId: string, settings: Value): Value {
    const offer = this.offered.get(placeId);
    const choice = this.choices.get(placeId);
    if ((!offer && !choice) || !isSettings(settings)) {
      return settings;
    }

    const lent = offer ? { ...settings, providers: [...settings.providers, offer.provider], models: [...settings.models, ...offer.models] } : settings;
    if (!choice) {
      return lent as Value;
    }

    return {
      ...lent,
      activeModel: choice.model,
      activeVariants: choice.variant ? { ...settings.activeVariants, [choice.model]: choice.variant } : settings.activeVariants,
      orchestrator: { ...settings.orchestrator, isOn: false }
    };
  }
}
