// The custom-provider and gateway-wrapper half of tools/scripts/test-providers.ts, which runs it.
import { createStripMessageNamesFetch, ProviderError } from '@mempengy/core/agent/providers';
import type { CustomOpenAIProvider, ProviderRegistry } from '@mempengy/core/agent/providers';
import type { Settings } from '@mempengy/core/settings';

/** What the built model was configured with. */
export type Resolved = {
  _defaultConfig: {
    modelProvider?: string;
    model?: string;
    apiKey?: string;
    reasoningEffort?: string;
    configuration: { baseURL: string; defaultHeaders: Record<string, string> };
  };
};

/** The body an OpenAI-style `/models` endpoint answers with. */
// oxlint-disable-next-line id-denylist -- `data` is the field name in the providers' wire format
export const modelList = (models: object[]) => ({ data: models });

interface Checks {
  ok: (name: string, cond: unknown) => void;
  settings: Settings;
  resolveModel: (id: string, settings: Settings) => ReturnType<ProviderRegistry['resolveModel']>;
  listCustomModels: (baseUrl: string, apiKey: string, fetchFn: typeof fetch) => ReturnType<CustomOpenAIProvider['listModels']>;
}

export async function checkCustomProviders({ ok, settings, resolveModel, listCustomModels }: Checks) {
  // ---- custom providers resolve like the gateways, minus the routing header ----
  const cu2 = settings.addCustomProvider('Solo', 'https://solo.example.com/v1', 'KEY-5');
  settings.setProviderModels(cu2.id, [{ id: 'solo-model', variants: ['low', 'high'] }]);
  settings.setVariant(`${cu2.id}:solo-model`, 'high');
  const c1 = (await resolveModel(`${cu2.id}:solo-model`, settings)) as unknown as Resolved;
  ok(
    'a custom provider resolves against its own base URL, with its own key',
    c1._defaultConfig.configuration.baseURL === 'https://solo.example.com/v1' &&
      c1._defaultConfig.apiKey === 'KEY-5' &&
      c1._defaultConfig.reasoningEffort === 'high' &&
      c1._defaultConfig.configuration.defaultHeaders === undefined
  );
  settings.removeCustomProvider(cu2.id);
  let msg2 = '';
  try {
    await resolveModel(`${cu2.id}:solo-model`, settings);
  } catch (e) {
    msg2 = (e as Error).message;
  }

  ok('a model of a removed custom provider is unknown now', /Unknown provider/.test(msg2));
  // ---- listCustomModels: GET {baseUrl}/models, bearer key, OpenAI-shaped parsing with variants ----
  let curl = '';
  let cinit: RequestInit | undefined;
  const cresp = ((url: string, init?: RequestInit) => {
    curl = String(url);
    cinit = init;

    return new Response(JSON.stringify(modelList([{ id: 'a' }, { id: 'a', capabilities: { reasoning: { effort: ['high', 'low'] } } }, { id: 'b' }])), {
      status: 200
    });
  }) as unknown as typeof fetch;
  const cl = await listCustomModels('https://solo.example.com/v1/', 'KEY-5', cresp);
  ok(
    'listCustomModels hits {baseUrl}/models (slash stripped) with a bearer header',
    curl === 'https://solo.example.com/v1/models' && (cinit!.headers as Record<string, string>).authorization === 'Bearer KEY-5'
  );
  ok('listCustomModels dedupes and keeps variants', JSON.stringify(cl) === JSON.stringify([{ id: 'a', variants: ['low', 'high'] }, { id: 'b' }]));
  const cerr = await listCustomModels('https://solo.example.com/v1', 'KEY-5', (() => {
    throw new Error('offline');
  }) as typeof fetch).then(
    () => null,
    (e) => e as ProviderError
  );
  ok('an unreachable custom endpoint reports it', cerr instanceof ProviderError && /Could not reach/.test(cerr.message));
  // ---- the gateway wrapper drops message names, nothing else ----
  let sentBody = '';
  const strip = createStripMessageNamesFetch((async (_u: string, init: RequestInit) => {
    sentBody = init.body as string;

    return new Response('{}');
  }) as unknown as typeof fetch);
  await strip('http://x', {
    method: 'POST',
    body: JSON.stringify({
      model: 'm',
      messages: [
        { role: 'tool', name: 'ls', tool_call_id: 'c', content: 'a' },
        { role: 'user', content: 'hi', name: 'bob' }
      ]
    })
  });
  const sent = JSON.parse(sentBody) as { model: string; messages: { tool_call_id?: string; content: string }[] };
  ok(
    'gateway wrapper removes message names but keeps ids and content',
    sent.model === 'm' && sent.messages.every((message) => !('name' in message)) && sent.messages[0].tool_call_id === 'c' && sent.messages[1].content === 'hi'
  );
  await strip('http://x', { method: 'POST', body: 'not json' });
  ok('non-JSON bodies pass through untouched', sentBody === 'not json');
}
