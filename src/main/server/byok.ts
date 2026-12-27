import { OpenAIProvider } from '../agent/providers/openai';
import type { ProviderRequestContext } from '../agent/providers/types';
import type { ModelEntry, PublicSettings, SettingsPatch } from '../../shared/ipc';
import { getUser } from './identity';

const providerId = 'desktop-openai';
const expired = 'Reconnect your desktop API key in Settings and send your message again.';

interface KeySession {
  key: string;
  models: ModelEntry[];
  selected?: string;
}

/** A session owns its key and temporary model choice. Cached chat models resolve the key anew on each request. */
export class DesktopKeys extends OpenAIProvider {
  override readonly meta = { ...new OpenAIProvider().meta, id: providerId, source: 'byok' as const, supportsUsageLimits: false };
  private readonly sessions = new Map<string, KeySession>();
  constructor(private readonly send: typeof fetch = fetch) {
    super();
  }

  async connect(key: string) {
    const session = getUser().sessionGeneration;
    const entry: KeySession = { key, models: [] };
    this.sessions.set(session, entry);
    try {
      const models = await super.listModels({ apiKey: key, fetch: this.request });
      if (this.sessions.get(session) !== entry) {
        throw new Error(expired);
      }

      entry.models = models.map((model) => ({ ...model, provider: providerId }));
    } catch {
      if (this.sessions.get(session) === entry) {
        this.sessions.delete(session);
      }

      throw new Error('Could not connect your API key. Check your desktop settings.');
    }
  }

  remove(session: string) {
    this.sessions.delete(session);
  }

  override clearCache() {
    this.sessions.clear();
    super.clearCache();
  }

  get selected() {
    return this.sessions.get(getUser().sessionGeneration)?.selected;
  }

  select(patch: SettingsPatch) {
    const session = this.sessions.get(getUser().sessionGeneration);
    if (!patch.activeModel) {
      return false;
    }

    if (!session) {
      if (patch.activeModel.startsWith(`${providerId}:`)) {
        throw new Error(expired);
      }

      return false;
    }

    if (!patch.activeModel.startsWith(`${providerId}:`)) {
      session.selected = undefined;

      return false;
    }

    if (!session.models.some((model) => `${providerId}:${model.id}` === patch.activeModel)) {
      throw new Error(expired);
    }

    session.selected = patch.activeModel;

    return true;
  }

  publicSettings(settings: PublicSettings): PublicSettings {
    const session = this.sessions.get(getUser().sessionGeneration);

    return {
      ...settings,
      providers: settings.providers.filter((provider) => provider.id !== providerId || !!session?.models.length),
      models: [...settings.models, ...(session?.models ?? [])],
      activeModel: session?.selected ?? settings.activeModel,
      orchestrator: session?.selected ? { ...settings.orchestrator, isOn: false } : settings.orchestrator
    };
  }

  private readonly request: typeof fetch = async (input, init) => {
    const request = new Request(input, init);
    if (new URL(request.url).origin !== 'https://api.openai.com') {
      throw new Error('Invalid provider destination');
    }

    const session = this.sessions.get(getUser().sessionGeneration);
    if (!session) {
      throw new Error(expired);
    }

    request.headers.set('authorization', `Bearer ${session.key}`);
    const response = await this.send(request, { redirect: 'error' });
    if (!response.ok) {
      return Response.json({ error: { message: 'Personal model request failed' } }, { status: response.status });
    }

    return response;
  };

  override async createChatModel(modelId: string, variant: string, context: ProviderRequestContext) {
    if (!this.sessions.get(getUser().sessionGeneration)?.models.some((model) => model.id === modelId)) {
      throw new Error(expired);
    }

    return super.createChatModel(modelId, variant, { apiKey: 'session', fetch: this.request, callbacks: context.callbacks });
  }
}
