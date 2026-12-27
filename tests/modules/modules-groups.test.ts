import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { silentLogger } from '@mempengy/hub-sdk/context';
import { loadManagedModels } from '@mempengy/server/managed-models';
import { requestIdentity } from '@mempengy/server/identity';
import { ModuleConfigError } from '@mempengy/hub-sdk/errors';
import { checkModelAuthorizerConformance, createModelAuthorizerInput } from '@mempengy/hub-sdk/testing';
import createGroupAuthorizer, { compileModelPattern } from '@mempengy/model-authorizer-groups';

const rules = [
  { groups: ['researchers'], models: ['company/*'] },
  { groups: ['staff'], models: ['company/general', 'other/exact'] }
];

function decide(authorizer: ReturnType<typeof createGroupAuthorizer>, groups: string[] | undefined, provider: string, model: string) {
  const input = createModelAuthorizerInput({
    user: { issuer: 'test', id: 'test:user', sessionGeneration: '1', claims: {}, ...(groups ? { groups } : {}) },
    provider: { id: provider, name: provider },
    model: { id: model, upstreamModel: model, name: model }
  });

  return authorizer.authorize(input);
}

describe('@mempengy/model-authorizer-groups', () => {
  it('allows one group models and denies another', async () => {
    const authorizer = createGroupAuthorizer({ rules, cacheTtlSeconds: 60 });
    assert.deepEqual(await decide(authorizer, ['researchers'], 'company', 'big'), { allowed: true, headers: {}, cacheTtlSeconds: 60 });
    assert.deepEqual(await decide(authorizer, ['staff'], 'company', 'big'), { allowed: false, cacheTtlSeconds: 60 });
    assert.equal((await decide(authorizer, ['staff'], 'company', 'general')).allowed, true);
    assert.equal((await decide(authorizer, ['staff'], 'other', 'exact')).allowed, true);
    assert.equal((await decide(authorizer, ['staff'], 'other', 'exact2')).allowed, false);
  });

  it('matches globs literally except for the star', () => {
    assert.ok(compileModelPattern('p/*').test('p/anything'));
    assert.ok(compileModelPattern('p/gpt-*').test('p/gpt-5.1'));
    assert.ok(!compileModelPattern('p/gpt-5.1').test('p/gpt-5x1'));
    assert.ok(!compileModelPattern('p/*').test('q/p/x'));
    assert.ok(!compileModelPattern('p/m').test('p/mm'));
  });

  it('denies a user with no groups, unless a rule names everyone', async () => {
    const strict = createGroupAuthorizer({ rules });
    assert.equal((await decide(strict, undefined, 'company', 'big')).allowed, false);
    assert.equal((await decide(strict, [], 'company', 'big')).allowed, false);
    const open = createGroupAuthorizer({ rules: [{ groups: ['everyone'], models: ['company/general'] }] });
    assert.equal((await decide(open, undefined, 'company', 'general')).allowed, true);
    assert.equal((await decide(open, undefined, 'company', 'big')).allowed, false);
  });

  it('fails closed on bad options when the factory is called', () => {
    const bad: unknown[] = [
      undefined,
      null,
      [],
      {},
      { rules: [] },
      { rules: 'x' },
      { rules },
      { rules: [{ groups: [], models: ['a/b'] }] },
      { rules: [{ groups: ['g'], models: [] }] },
      { rules: [{ groups: ['g'], models: [''] }] },
      { rules: [{ groups: ['g'], models: ['a/b'], extra: 1 }] },
      { rules: [{ groups: ['g'], models: ['a/b'] }], cacheTtlSeconds: -1 },
      { rules: [{ groups: ['g'], models: ['a/b'] }], cacheTtlSeconds: 'soon' },
      { rules: [{ groups: ['g'], models: ['a/b'] }], typo: true }
    ];
    // `{ rules }` is valid; it is listed only to prove that the rest differ from it.
    for (const options of bad.filter((_item, index) => index !== 6)) {
      assert.throws(() => createGroupAuthorizer(options), ModuleConfigError, JSON.stringify(options));
    }

    assert.doesNotThrow(() => createGroupAuthorizer({ rules }));
  });

  it('passes the SDK conformance checks', async () => {
    const authorizer = createGroupAuthorizer({ rules });
    const problems = await checkModelAuthorizerConformance(authorizer, [
      createModelAuthorizerInput({ user: { issuer: 't', id: 't:a', sessionGeneration: '1', claims: {}, groups: ['researchers'] } }),
      createModelAuthorizerInput()
    ]);
    assert.deepEqual(problems, []);
  });
});

describe('group authorizer through the server configuration', () => {
  it('is named by package in providers.yaml and filters models by the signed-in groups', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'pengy-groups-'));
    try {
      await writeFile(
        join(dir, 'providers.yaml'),
        `version: 1
modelAuthorizers:
  by-group:
    module: '@mempengy/model-authorizer-groups'
    options:
      rules:
        - groups: [researchers]
          models: ['company/*']
        - groups: [staff]
          models: ['company/general']
providers:
  - id: company
    name: Company
    protocol: openai-compatible
    baseUrl: https://models.example.org/v1
    authorizer: by-group
    models:
      - { id: general, model: g, name: General }
      - { id: big, model: b, name: Big }
`
      );
      const [provider] = await loadManagedModels(join(dir, 'providers.yaml'), { logger: silentLogger });
      const listFor = (groups: string[], id: string) =>
        requestIdentity.run({ issuer: 'test', id, sessionGeneration: '1', claims: {}, groups }, async () =>
          (await provider.listModels()).map((model) => model.id)
        );
      assert.deepEqual(await listFor(['researchers'], 'test:a'), ['general', 'big']);
      assert.deepEqual(await listFor(['staff'], 'test:b'), ['general']);
      assert.deepEqual(await listFor([], 'test:c'), []);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
