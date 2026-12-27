import { readFile } from 'node:fs/promises';
import { isAbsolute, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ModuleLoadError } from '@mempengy/hub-sdk/errors';
import type { ModuleContext, ModuleLogger } from '@mempengy/hub-sdk/context';
import { supportedApiVersions, type ModuleKind } from '@mempengy/hub-sdk/version';

/** A package shipped inside the server. `load` is a static dynamic import, so bundlers can see it and nothing runs until it is called. */
export interface BundledModule {
  version: string;
  load: () => Promise<unknown>;
}

export type BundledModules = Readonly<Record<string, BundledModule>>;

export interface LoadModuleOptions {
  kind: ModuleKind;
  /** Folder of the configuration file. Paths resolve against it. */
  configDir: string;
  /** Where third-party packages are installed. Defaults to `<configDir>/node_modules`. */
  modulesDir?: string;
  bundled: BundledModules;
  /** If set, only these package names and paths (resolved against `configDir`) may load. */
  allow?: readonly string[];
  logger: ModuleLogger;
}

export type ModuleSource = 'path' | 'bundled' | 'package';

type Factory = (options: unknown, context: ModuleContext) => unknown;

export interface LoadedModule {
  spec: string;
  kind: ModuleKind;
  source: ModuleSource;
  /** A file path, or a `bundled:<name>` marker for a bundled package. */
  resolvedPath: string;
  version: string | undefined;
  /** The contract version the module declared, or undefined if it declared none. */
  declaredApiVersion: number | undefined;
  /** Calls the factory as `factory(options, context)` and checks the instance's `apiVersion` if the module declared none. */
  instantiate<Instance>(options: unknown, context: ModuleContext): Promise<Instance>;
}

const PACKAGE_NAME = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/;

/** A spec is a path when it starts with `.` or `/`. */
export function isPathSpec(spec: string): boolean {
  return spec.startsWith('.') || isAbsolute(spec);
}

function fail(message: string, cause?: unknown): never {
  throw new ModuleLoadError(message, cause === undefined ? undefined : { cause });
}

function readExportTarget(target: unknown): string | undefined {
  if (typeof target === 'string') {
    return target;
  }

  if (Array.isArray(target)) {
    for (const item of target) {
      const found = readExportTarget(item);
      if (found) {
        return found;
      }
    }

    return undefined;
  }

  if (target && typeof target === 'object') {
    const conditions = target as Record<string, unknown>;
    for (const condition of ['import', 'node', 'default']) {
      const found = readExportTarget(conditions[condition]);
      if (found) {
        return found;
      }
    }
  }

  return undefined;
}

interface PackageManifest {
  name?: string;
  version?: string;
  main?: string;
  module?: string;
  exports?: unknown;
}

async function readManifest(directory: string): Promise<PackageManifest | undefined> {
  try {
    return JSON.parse(await readFile(join(directory, 'package.json'), 'utf8')) as PackageManifest;
  } catch {
    return undefined;
  }
}

function isAllowed(spec: string, configDir: string, allow: readonly string[] | undefined): boolean {
  if (!allow) {
    return true;
  }

  const normalize = (value: string) => (isPathSpec(value) ? resolve(configDir, value) : value);

  return allow.some((entry) => normalize(entry) === normalize(spec));
}

function readDeclaredApiVersion(imported: Record<string, unknown>, factory: Factory): number | undefined {
  const declared = imported.apiVersion ?? (factory as unknown as { apiVersion?: unknown }).apiVersion;
  if (declared === undefined) {
    return undefined;
  }

  if (typeof declared !== 'number') {
    fail('Module declares an invalid apiVersion');
  }

  return declared;
}

function describe(version: number | undefined): string {
  return version === undefined ? 'none' : String(version);
}

/**
 * Finds, imports and checks one module named in the configuration. Imports only what is named, lazily, and never runs npm.
 * Throws `ModuleLoadError` with a message that is safe to show; the original error, if any, is on `cause`.
 */
export async function loadModule(spec: string, options: LoadModuleOptions): Promise<LoadedModule> {
  const { kind, configDir, bundled, logger } = options;
  if (typeof spec !== 'string' || !spec.trim()) {
    fail('Module name or path is empty');
  }

  if (!isAllowed(spec, configDir, options.allow)) {
    fail(`Module ${spec} is not in modules.allow`);
  }

  let source: ModuleSource;
  let resolvedPath: string;
  let version: string | undefined;
  let imported: unknown;

  if (isPathSpec(spec)) {
    source = 'path';
    resolvedPath = resolve(configDir, spec);
    try {
      imported = await import(/* @vite-ignore */ pathToFileURL(resolvedPath).href);
    } catch (cause) {
      fail(`Could not import module ${spec}`, cause);
    }
  } else {
    if (!PACKAGE_NAME.test(spec)) {
      fail(`Invalid module name ${spec}`);
    }

    const modulesDir = resolve(configDir, options.modulesDir ?? join(configDir, 'node_modules'));
    const directory = join(modulesDir, spec);
    const manifest = await readManifest(directory);
    const entry = Object.hasOwn(bundled, spec) ? bundled[spec] : undefined;
    if (entry) {
      if (manifest) {
        fail(`Module ${spec} is bundled with the server and cannot be replaced from ${modulesDir}`);
      }

      source = 'bundled';
      resolvedPath = `bundled:${spec}`;
      version = entry.version;
      try {
        imported = await entry.load();
      } catch (cause) {
        fail(`Could not import bundled module ${spec}`, cause);
      }
    } else {
      if (!manifest) {
        fail(`Module ${spec} is not bundled and was not found in ${modulesDir}`);
      }

      source = 'package';
      version = manifest.version;
      const exportsField = manifest.exports;
      const rootExport =
        exportsField && typeof exportsField === 'object' && !Array.isArray(exportsField) && '.' in exportsField
          ? (exportsField as Record<string, unknown>)['.']
          : exportsField;
      const entryFile = readExportTarget(rootExport) ?? manifest.module ?? manifest.main ?? 'index.js';
      resolvedPath = resolve(directory, entryFile);
      if (!resolvedPath.startsWith(directory)) {
        fail(`Module ${spec} points outside its own folder`);
      }

      try {
        imported = await import(/* @vite-ignore */ pathToFileURL(resolvedPath).href);
      } catch (cause) {
        fail(`Could not import module ${spec}`, cause);
      }
    }
  }

  const namespace = (imported ?? {}) as Record<string, unknown>;
  const factory = namespace.default;
  if (typeof factory !== 'function') {
    fail(`Module ${spec} must export a default factory function`);
  }

  const declaredApiVersion = readDeclaredApiVersion(namespace, factory as Factory);
  if (declaredApiVersion === undefined && kind === 'model-authorizer') {
    logger.info('module declares no apiVersion, treating it as 1', { kind, module: spec });
  } else if (declaredApiVersion !== undefined && !supportedApiVersions.includes(declaredApiVersion)) {
    fail(`Module ${spec} needs apiVersion ${declaredApiVersion}; this server supports ${supportedApiVersions.join(', ')}`);
  }

  logger.info('module loaded', { kind, module: spec, source, path: resolvedPath, version: version ?? 'unknown' });

  return {
    spec,
    kind,
    source,
    resolvedPath,
    version,
    declaredApiVersion,
    async instantiate<Instance>(moduleOptions: unknown, context: ModuleContext): Promise<Instance> {
      const instance = (await (factory as Factory)(moduleOptions, context)) as { apiVersion?: unknown } | null | undefined;
      if (!instance || typeof instance !== 'object') {
        fail(`Module ${spec} did not return an object`);
      }

      if (declaredApiVersion === undefined) {
        const instanceVersion = kind === 'model-authorizer' && instance.apiVersion === undefined ? 1 : instance.apiVersion;
        if (typeof instanceVersion !== 'number' || !supportedApiVersions.includes(instanceVersion)) {
          fail(
            `Module ${spec} needs apiVersion ${describe(typeof instanceVersion === 'number' ? instanceVersion : undefined)}; this server supports ${supportedApiVersions.join(', ')}`
          );
        }
      }

      return instance as Instance;
    }
  };
}
