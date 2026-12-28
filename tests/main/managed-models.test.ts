import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadManagedModels } from '@mempengy/server/managed-models';
import { createNodePlatform } from '@mempengy/core/platform';
import { bootCore } from '@mempengy/server/boot-core';
import { runAsLocalUser } from '../support/as-user';

describe('server managed models', () => {
  it('loads a YAML catalog, filters denied models and applies hook headers to model calls', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'pengy-managed-'));
    try {
      await writeFile(
        join(dir, 'authorizer.mjs'),
        `export default () => ({ authorize: async ({model}) => model.id === 'allowed' ? {allowed: true, headers: {Authorization: 'Bearer hook-token'}, cacheTtlSeconds: 0} : {allowed: false, cacheTtlSeconds: 0} });`
      );
      await writeFile(
        join(dir, 'providers.yaml'),
        `version: 1
modelAuthorizers:
  company:
    module: ./authorizer.mjs
providers:
  - id: company
    name: Company
    protocol: openai-compatible
    baseUrl: https://models.example.org/v1
    headers:
      X-Organization: research
    authorizer: company
    models:
      - id: allowed
        model: upstream-model
        name: Allowed
      - id: denied
        model: other
        name: Denied
`
      );
      const [provider] = await loadManagedModels(join(dir, 'providers.yaml'));
      const available = await provider.listModels();
      assert.deepEqual(
        available.map((model) => model.id),
        ['allowed']
      );
      let observed: Request | undefined;
      const model = await provider.createChatModel('allowed', '', {
        fetch: async (request) => {
          observed = request as Request;

          return Response.json({
            id: 'chatcmpl-test',
            object: 'chat.completion',
            created: 1,
            model: 'upstream-model',
            choices: [{ index: 0, message: { role: 'assistant', content: 'hello' }, finish_reason: 'stop' }]
          });
        }
      });
      const response = await model.invoke('hello', { signal: AbortSignal.timeout(3000) });
      assert.equal(response.content, 'hello');
      assert.equal(observed?.headers.get('authorization'), 'Bearer hook-token');
      assert.equal(observed?.headers.get('x-organization'), 'research');
      const denied = await provider.createChatModel('denied', '', {
        fetch: async () => {
          throw new Error('must not reach provider');
        }
      });
      await assert.rejects(denied.invoke('hello', { signal: AbortSignal.timeout(3000) }));
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('rejects insecure endpoints and unknown authorizers', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'pengy-managed-'));
    try {
      const file = join(dir, 'providers.yaml');
      const config = `version: 1
providers:
  - id: company
    name: Company
    protocol: openai-compatible
    baseUrl: http://example.org/v1
    models:
      - id: model
        model: upstream
        name: Model
`;
      await writeFile(file, config);
      await assert.rejects(loadManagedModels(file), /Invalid provider URL/);
      await writeFile(file, config.replace('http://example.org', 'https://example.org').replace('    models:', '    authorizer: missing\n    models:'));
      await assert.rejects(loadManagedModels(file), /Unknown authorizer/);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('publishes managed models through the server settings without exposing headers', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'pengy-managed-boot-'));
    try {
      const file = join(dir, 'providers.yaml');
      await writeFile(
        file,
        `version: 1
providers:
  - id: company
    name: Company
    protocol: openai-compatible
    baseUrl: https://example.org/v1
    headers:
      Authorization: Bearer private-value
    models:
      - id: model
        model: upstream
        name: Example Model
`
      );
      const { platform, events } = createNodePlatform({ appVersion: 'test' });
      const core = await bootCore({ dataDir: join(dir, 'data'), platform, events, providersFile: file });
      try {
        const settings = await runAsLocalUser(() => core.handlers['settings:get']('test'));
        assert.match(JSON.stringify(settings), /Example Model/);
        assert.doesNotMatch(JSON.stringify(settings), /private-value/);
        assert.match(JSON.stringify(settings), /"source":"server"/);
      } finally {
        await core.shutdown();
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
