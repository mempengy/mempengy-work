// The models a container has beside the built-in ones and the features': those a person's desktop lends for a turn, and those the
// operator configured. Neither has a key here: every request goes to the gateway, which adds what it needs.
import { initChatModel } from 'langchain/chat_models/universal';
import type { BaseLanguageModel } from '@langchain/core/language_models/base';
import type { Modality, ModelEntry, ProviderMeta, ProviderUsage } from '@mempengy/shared/ipc';
import { lentProviderOf } from '@mempengy/shared/model-lend';
import { defaultContextWindow, defaultSupportsModality } from '../../agent/providers/helpers';
import { createDesktopProviders } from '../../agent/providers/lent';
import { getCurrentThreadId } from '../../agent/providers/thread-context';
import type { ModelProvider, ProviderModelEntry, ProviderRequestContext } from '../../agent/providers/types';
import { chatAccessFor, type ChatLends } from '../../chat-lends';
import type { Settings } from '../../settings';
import type { ThreadStore } from '../../threads';
import type { ContainerProvider, ManagedContainerModels } from '../protocol';

class ManagedProxyProvider implements ModelProvider {
  readonly meta: ProviderMeta;

  constructor(
    id: string,
    private readonly managed: ManagedContainerModels
  ) {
    this.meta = {
      id,
      label: managed.label,
      source: 'server',
      mark: managed.label.slice(0, 2).toUpperCase(),
      auth: [{ kind: 'url', defaultUrl: '' }],
      isShareable: false,
      supportsToolResultImages: false,
      supportsUsageLimits: false
    };
  }

  /** The control plane lists them, asking who may use which. */
  async listModels(): Promise<ProviderModelEntry[]> {
    return [];
  }

  async createChatModel(modelId: string, variant: string, context: ProviderRequestContext): Promise<BaseLanguageModel> {
    const model = this.managed.models.find((each) => each.id === modelId);
    if (!model && !this.managed.isAutoPopulated) {
      throw new Error('Unknown managed model');
    }

    const upstreamModel = model ? model.model : modelId;

    return (await initChatModel(upstreamModel, {
      modelProvider: 'openai',
      apiKey: 'managed',
      maxRetries: 0,
      callbacks: context.callbacks,
      configuration: { baseURL: this.managed.baseUrl, fetch: context.fetch },
      ...(variant ? { reasoningEffort: variant } : {})
    })) as unknown as BaseLanguageModel;
  }

  supportsModality(model: ModelEntry | undefined, modelId: string, modality: Modality): boolean {
    if (this.managed.isAutoPopulated) {
      return defaultSupportsModality(model, modelId, modality, this.meta.id);
    }

    return model?.modalities?.input.includes(modality) ?? modality === 'text';
  }

  getContextWindow(model: ModelEntry | undefined, modelId: string): number {
    if (this.managed.isAutoPopulated) {
      return defaultContextWindow(model, modelId, this.meta.id);
    }

    return model?.contextWindow ?? 128000;
  }

  async getUsageLimits(): Promise<ProviderUsage | null> {
    return null;
  }
}

export function createContainerModels(configured: readonly ContainerProvider[], lends?: ChatLends): ModelProvider[] {
  const lent = createDesktopProviders(
    (_sourceId, context) => context,
    (fullModelId) => {
      const lend = lends?.lendOf(getCurrentThreadId());

      return lend?.model === fullModelId ? lend : undefined;
    }
  ).map(({ provider }) => provider);
  const managed = configured.flatMap(({ id, managed }) => (managed ? [new ManagedProxyProvider(id, managed)] : []));

  return [...lent, ...managed];
}

/** Which lent model each chat runs on, as the calls that started its turns said. */
export function openChatLends(lends: ChatLends, settings: Settings, threads: Pick<ThreadStore, 'cached'>) {
  settings.sessionModel = () => lends.modelOf(getCurrentThreadId());
  settings.sessionVariant = (model) => lends.variantOf(getCurrentThreadId(), model);

  return chatAccessFor(lends, {
    lastModelOf: (threadId) => threads.cached(threadId)?.model,
    isLentModel: (model) => lentProviderOf(model) !== undefined
  });
}
