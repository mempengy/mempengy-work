import { ModuleConfigError } from '@mempengy/hub-sdk/errors';
import type { ModelAuthorizationInput, ModelAuthorizer } from '@mempengy/hub-sdk/model-authorizer';

/** The contract version this module was written for. */
export const apiVersion = 1;

/** A group name that matches every signed-in user, including one with no groups. Must be listed explicitly. */
export const everyoneGroup = 'everyone';

export interface GroupRule {
  groups: string[];
  /** `provider/model` or a glob such as `provider/*`. `*` matches any run of characters. */
  models: string[];
}

export interface GroupAuthorizerOptions {
  rules: GroupRule[];
  cacheTtlSeconds?: number;
}

interface CompiledRule {
  groups: ReadonlySet<string>;
  patterns: RegExp[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function readStringList(value: unknown, label: string): string[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw new ModuleConfigError(`${label} must be a non-empty list`);
  }

  return value.map((item) => {
    if (typeof item !== 'string' || !item.trim() || /\s/.test(item)) {
      throw new ModuleConfigError(`${label} must contain only non-empty strings without spaces`);
    }

    return item;
  });
}

/** Compiles a model glob. Only `*` is special; everything else is matched literally and the whole name must match. */
export function compileModelPattern(pattern: string): RegExp {
  const source = pattern
    .split('*')
    .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
    .join('.*');

  return new RegExp(`^${source}$`);
}

function readOptions(options: unknown): { rules: CompiledRule[]; cacheTtlSeconds: number } {
  if (!isRecord(options)) {
    throw new ModuleConfigError('Group authorizer options must be an object');
  }

  for (const key of Object.keys(options)) {
    if (key !== 'rules' && key !== 'cacheTtlSeconds') {
      throw new ModuleConfigError(`Unknown group authorizer option ${key}`);
    }
  }

  if (!Array.isArray(options.rules) || options.rules.length === 0) {
    throw new ModuleConfigError('Group authorizer needs a non-empty rules list');
  }

  const cacheTtlSeconds = options.cacheTtlSeconds ?? 300;
  if (typeof cacheTtlSeconds !== 'number' || !Number.isFinite(cacheTtlSeconds) || cacheTtlSeconds < 0 || cacheTtlSeconds > 86400) {
    throw new ModuleConfigError('cacheTtlSeconds must be a number from 0 to 86400');
  }

  const rules = options.rules.map((raw, index): CompiledRule => {
    if (!isRecord(raw)) {
      throw new ModuleConfigError(`Rule ${index} must be an object`);
    }

    for (const key of Object.keys(raw)) {
      if (key !== 'groups' && key !== 'models') {
        throw new ModuleConfigError(`Unknown key ${key} in rule ${index}`);
      }
    }

    const groups = readStringList(raw.groups, `Rule ${index} groups`);
    const models = readStringList(raw.models, `Rule ${index} models`);

    return { groups: new Set(groups), patterns: models.map(compileModelPattern) };
  });

  return { rules, cacheTtlSeconds };
}

/** Creates the authorizer. Any problem with `options` throws here, so the server refuses to start rather than guess. */
export default function createGroupAuthorizer(options: unknown): ModelAuthorizer {
  const { rules, cacheTtlSeconds } = readOptions(options);

  return {
    apiVersion: 1,
    async authorize({ user, provider, model }: ModelAuthorizationInput) {
      const userGroups = new Set(Array.isArray(user.groups) ? user.groups.filter((group) => typeof group === 'string') : []);
      const name = `${provider.id}/${model.id}`;
      const isAllowed = rules.some(
        (rule) =>
          (rule.groups.has(everyoneGroup) || [...rule.groups].some((group) => userGroups.has(group))) && rule.patterns.some((pattern) => pattern.test(name))
      );

      return isAllowed ? { allowed: true, headers: {}, cacheTtlSeconds } : { allowed: false, cacheTtlSeconds };
    }
  };
}
