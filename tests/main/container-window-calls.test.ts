// The split of the window handlers: each channel has the handler or handlers its placement asks for, on the side that answers it, and
// the side a container runs reaches nothing that only the control plane may use.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { build } from 'esbuild';
import { channelOf, type Placement } from '@mempengy/shared/contrib';
import { contracts } from '@mempengy/shared/features/registry';
import { CORE_PLACEMENT } from '@mempengy/core/container/placement';
import { createControlHandlers, type ControlDeps } from '@mempengy/core/ipc/control';
import { createWorkingHandlers, type WorkingDeps } from '@mempengy/core/ipc/working';
import { mainFeatures } from '@mempengy/features/main';

/** Stands for any dependency: making the handlers asks nothing of them. */
const anything = (): never => {
  const target = (() => anything()) as unknown as object;

  return new Proxy(target, { get: (_target, property) => (property === 'then' ? undefined : anything()) }) as never;
};

const depsWith = <Deps>(known: object): Deps =>
  new Proxy(known as Record<string | symbol, unknown>, { get: (target, property) => (property in target ? target[property] : anything()) }) as Deps;

const channelsPlaced = (...placements: Placement[]) =>
  Object.entries(CORE_PLACEMENT)
    .filter(([, placement]) => placements.includes(placement))
    .map(([channel]) => channel)
    .sort();

test('the control plane has exactly the handlers of the data, secret, live and split channels', () => {
  const control = createControlHandlers(depsWith<ControlDeps>({}));

  assert.deepEqual(Object.keys(control.answers).sort(), channelsPlaced('data', 'secret'));
  assert.deepEqual(Object.keys(control.atRest).sort(), channelsPlaced('live'));
  assert.deepEqual(Object.keys(control.firstHalves).sort(), channelsPlaced('split'));
});

test('a container has exactly the handlers of the container, live and split channels', () => {
  const working = createWorkingHandlers(depsWith<WorkingDeps>({ cluster: undefined, leases: undefined, remoteAnswers: undefined }));

  assert.deepEqual(Object.keys(working).sort(), channelsPlaced('container', 'live', 'split'));
});

test('a container registers its features’ channels and no other', () => {
  const working = createWorkingHandlers(depsWith<WorkingDeps>({ cluster: undefined, leases: undefined, remoteAnswers: undefined }), (handle) => {
    handle('contrib:huddle:get', () => 'live');
    handle('contrib:web:setSearch', () => 'data');
    handle('contrib:worker:list', () => 'live');
  });

  assert.ok('contrib:huddle:get' in working);
  assert.ok(!('contrib:web:setSearch' in working));
});

test('every feature with window calls has a contract in the list', () => {
  const named = new Set(contracts.map((contract) => contract.id));
  for (const { manifest, controlSetup } of mainFeatures) {
    assert.ok(!controlSetup || named.has(manifest.id), manifest.id);
  }
});

test('each feature answers its data, secret and live channels without an agent, and no other', async () => {
  for (const { manifest, controlSetup } of mainFeatures) {
    const placement = contracts.find((candidate) => candidate.id === manifest.id)?.placement ?? {};
    const expected = Object.entries(placement)
      .filter(([, where]) => where === 'data' || where === 'secret' || where === 'live')
      .map(([method]) => channelOf(manifest.id, method))
      .sort();
    const half = await controlSetup?.(anything());
    const answered = Object.keys(half?.ipc?.handlers ?? {})
      .map((method) => channelOf(manifest.id, method))
      .sort();
    assert.deepEqual(answered, expected, manifest.id);
    assert.ok(!Object.values(placement).includes('split'), `${manifest.id} has a split method with no halves`);
  }
});

/** The files a module brings into a program, by the imports that survive compiling. */
async function importsOf(entry: string): Promise<string[]> {
  const result = await build({
    entryPoints: [entry],
    bundle: true,
    write: false,
    metafile: true,
    platform: 'node',
    packages: 'external',
    format: 'esm',
    logLevel: 'silent',
    loader: { '.css': 'empty' }
  });

  return Object.keys(result.metafile.inputs);
}

test('what a container answers with is made of nothing of the control plane’s', async () => {
  const files = await importsOf('packages/core/src/ipc/working.ts');
  const forbidden = files.filter((file) => /container\/control|core\/src\/(storage|domains|data\/database)\/|settings\/secrets/.test(file));

  assert.deepEqual(forbidden, []);
});
