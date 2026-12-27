import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createModuleContext, type LogFields, type ModuleLogger } from '@mempengy/hub-sdk/context';
import { ModuleLoadError } from '@mempengy/hub-sdk/errors';
import { loadModule, type BundledModules } from '@mempengy/server/modules/loader';
import { bundledModules } from '@mempengy/server/modules/bundled';

interface LogEntry {
  message: string;
  fields?: LogFields;
}

const counters = globalThis as unknown as { __moduleImports?: Record<string, number> };

function createRecordingLogger(): { logger: ModuleLogger; entries: LogEntry[] } {
  const entries: LogEntry[] = [];
  const record = (message: string, fields?: LogFields) => {
    entries.push({ message, fields });
  };

  return { logger: { debug: record, info: record, warn: record, error: record }, entries };
}

let root: string;
let configDir: string;
let modulesDir: string;

async function writePackage(directory: string, name: string, manifest: Record<string, unknown>, code: string): Promise<void> {
  const packageDir = join(directory, name);
  await mkdir(packageDir, { recursive: true });
  await writeFile(join(packageDir, 'package.json'), JSON.stringify({ name, type: 'module', ...manifest }));
  await writeFile(join(packageDir, 'index.mjs'), code);
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'pengy-modules-'));
  configDir = join(root, 'config');
  modulesDir = join(configDir, 'node_modules');
  await mkdir(modulesDir, { recursive: true });
  counters.__moduleImports = {};
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const factorySource = (label: string, apiVersionExport = '') =>
  `${apiVersionExport}\nglobalThis.__moduleImports['${label}'] = (globalThis.__moduleImports['${label}'] ?? 0) + 1;\nexport default (options, context) => ({ apiVersion: 1, label: '${label}', options, hasContext: Boolean(context) });`;

describe('module loader', () => {
  it('loads a path module relative to the config folder and calls the factory with options and context', async () => {
    await mkdir(join(configDir, 'auth'));
    await writeFile(join(configDir, 'auth', 'one.mjs'), factorySource('path'));
    const { logger } = createRecordingLogger();
    const loaded = await loadModule('./auth/one.mjs', { kind: 'authenticator', configDir, bundled: {}, logger });
    assert.equal(loaded.source, 'path');
    assert.equal(loaded.resolvedPath, join(configDir, 'auth', 'one.mjs'));
    const instance = await loaded.instantiate<{ label: string; options: unknown; hasContext: boolean }>({ a: 1 }, createModuleContext({ configDir }));
    assert.deepEqual(instance, { apiVersion: 1, label: 'path', options: { a: 1 }, hasContext: true });
  });

  it('loads a bundled package without any node_modules lookup', async () => {
    const { logger } = createRecordingLogger();
    const loaded = await loadModule('@mempengy/model-authorizer-groups', { kind: 'model-authorizer', configDir, bundled: bundledModules, logger });
    assert.equal(loaded.source, 'bundled');
    assert.equal(loaded.version, '0.1.0');
    assert.equal(loaded.declaredApiVersion, 1);
  });

  it('loads any other package from modulesDir and reads its version', async () => {
    await writePackage(modulesDir, 'acme-auth', { version: '2.3.4', exports: { '.': { import: './index.mjs' } } }, factorySource('acme'));
    const { logger } = createRecordingLogger();
    const loaded = await loadModule('acme-auth', { kind: 'authenticator', configDir, bundled: {}, logger });
    assert.equal(loaded.source, 'package');
    assert.equal(loaded.version, '2.3.4');
    assert.equal(loaded.resolvedPath, join(modulesDir, 'acme-auth', 'index.mjs'));
  });

  it('honors a custom modulesDir and refuses a package that is not installed', async () => {
    const custom = join(root, 'elsewhere');
    await writePackage(custom, '@acme/provisioner', { version: '1.0.0', main: 'index.mjs' }, factorySource('scoped'));
    const { logger } = createRecordingLogger();
    const loaded = await loadModule('@acme/provisioner', { kind: 'provisioner', configDir, modulesDir: custom, bundled: {}, logger });
    assert.equal(loaded.version, '1.0.0');
    await assert.rejects(loadModule('@acme/missing', { kind: 'provisioner', configDir, modulesDir: custom, bundled: {}, logger }), ModuleLoadError);
  });

  it('refuses to let modulesDir shadow a bundled name', async () => {
    await writePackage(modulesDir, '@mempengy/model-authorizer-groups', { version: '9.9.9' }, factorySource('shadow'));
    const { logger } = createRecordingLogger();
    await assert.rejects(
      loadModule('@mempengy/model-authorizer-groups', { kind: 'model-authorizer', configDir, bundled: bundledModules, logger }),
      /cannot be replaced/
    );
    assert.equal(counters.__moduleImports?.shadow, undefined);
  });

  it('enforces modules.allow for names and for paths', async () => {
    await writeFile(join(configDir, 'ok.mjs'), factorySource('ok'));
    await writeFile(join(configDir, 'no.mjs'), factorySource('no'));
    const { logger } = createRecordingLogger();
    const allow = ['./ok.mjs', '@mempengy/model-authorizer-groups'];
    const base = { kind: 'model-authorizer' as const, configDir, bundled: bundledModules, allow, logger };
    await loadModule('./ok.mjs', base);
    await loadModule(join(configDir, 'ok.mjs'), base);
    await loadModule('@mempengy/model-authorizer-groups', base);
    await assert.rejects(loadModule('./no.mjs', base), /not in modules.allow/);
    await assert.rejects(loadModule('acme-auth', base), /not in modules.allow/);
    assert.equal(counters.__moduleImports?.no, undefined);
    await assert.rejects(loadModule('./ok.mjs', { ...base, allow: [] }), /not in modules.allow/);
  });

  it('refuses an unsupported apiVersion, from an export or from the instance', async () => {
    await writeFile(join(configDir, 'future.mjs'), factorySource('future', 'export const apiVersion = 2;'));
    await writeFile(join(configDir, 'late.mjs'), `export default () => ({ apiVersion: 7 });`);
    await writeFile(join(configDir, 'none.mjs'), `export default () => ({});`);
    const { logger } = createRecordingLogger();
    const context = createModuleContext({ configDir });
    await assert.rejects(loadModule('./future.mjs', { kind: 'authenticator', configDir, bundled: {}, logger }), /apiVersion 2/);
    const late = await loadModule('./late.mjs', { kind: 'provisioner', configDir, bundled: {}, logger });
    await assert.rejects(late.instantiate({}, context), /apiVersion 7/);
    const none = await loadModule('./none.mjs', { kind: 'provisioner', configDir, bundled: {}, logger });
    await assert.rejects(none.instantiate({}, context), /apiVersion none/);
  });

  it('treats a model authorizer with no apiVersion as version 1 and logs it', async () => {
    await writeFile(join(configDir, 'old.mjs'), `export default () => ({ authorize: async () => ({ allowed: false, cacheTtlSeconds: 0 }) });`);
    const { logger, entries } = createRecordingLogger();
    const loaded = await loadModule('./old.mjs', { kind: 'model-authorizer', configDir, bundled: {}, logger });
    assert.equal(loaded.declaredApiVersion, undefined);
    await loaded.instantiate({}, createModuleContext({ configDir }));
    assert.ok(entries.some((entry) => /no apiVersion/.test(entry.message)));
  });

  it('rejects a module with no default factory and an invalid package name', async () => {
    await writeFile(join(configDir, 'bad.mjs'), `export const x = 1;`);
    const { logger } = createRecordingLogger();
    await assert.rejects(loadModule('./bad.mjs', { kind: 'authenticator', configDir, bundled: {}, logger }), /default factory/);
    await assert.rejects(loadModule('../escape', { kind: 'authenticator', configDir, bundled: {}, logger }), ModuleLoadError);
    await assert.rejects(loadModule('Bad Name', { kind: 'authenticator', configDir, bundled: {}, logger }), /Invalid module name/);
  });

  it('imports only the modules that are named: installed but unnamed packages never run', async () => {
    await writePackage(modulesDir, 'named-one', { version: '1.0.0', main: 'index.mjs' }, factorySource('named'));
    await writePackage(modulesDir, 'sleeper', { version: '1.0.0', main: 'index.mjs' }, factorySource('sleeper'));
    const registry: BundledModules = {
      '@mempengy/bundled-sleeper': {
        version: '1.0.0',
        load: async () => {
          counters.__moduleImports!.bundledSleeper = 1;

          return { default: () => ({}) };
        }
      }
    };
    const { logger } = createRecordingLogger();
    await loadModule('named-one', { kind: 'authenticator', configDir, bundled: registry, logger });
    assert.equal(counters.__moduleImports?.named, 1);
    assert.equal(counters.__moduleImports?.sleeper, undefined);
    assert.equal(counters.__moduleImports?.bundledSleeper, undefined);
  });

  it('logs the resolved path and version of every module it loads', async () => {
    await writePackage(modulesDir, 'acme-auth', { version: '2.3.4', main: 'index.mjs' }, factorySource('log'));
    const { logger, entries } = createRecordingLogger();
    await loadModule('acme-auth', { kind: 'authenticator', configDir, bundled: {}, logger });
    await loadModule('@mempengy/model-authorizer-groups', { kind: 'model-authorizer', configDir, bundled: bundledModules, logger });
    const loadedEntries = entries.filter((entry) => entry.message === 'module loaded');
    assert.deepEqual(
      loadedEntries.map((entry) => [entry.fields?.module, entry.fields?.path, entry.fields?.version]),
      [
        ['acme-auth', join(modulesDir, 'acme-auth', 'index.mjs'), '2.3.4'],
        ['@mempengy/model-authorizer-groups', 'bundled:@mempengy/model-authorizer-groups', '0.1.0']
      ]
    );
  });
});
