// The secret of a request to a model the operator provides. What the person may use is asked for every request, as when the server
// calls the model itself, and the request reaches the model's two chat addresses and nothing else of the operator's service.
import type { ModelProvider, ProviderModelEntry } from '../../agent/providers/types';
import type { AskedRequest, GatewaySecret } from './gateway';
import { ContainerRefusal } from './refusal';

/** A provider the operator configured, as the server that loaded it knows it. */
export interface ManagedRules {
  /** Where its API is, as configured. */
  readonly baseUrl: string;
  /**
   * The headers for a request to the model of that upstream name, and the ID it is configured by. Asked as the user whose work is
   * running. Throws an `Error` whose message may be shown, when they may not.
   */
  admit(upstreamModel: string, hasTools: boolean): Promise<{ modelId: string; headers: Record<string, string> }>;
}

/** A provider the operator configured, with what a container is told of it. */
export interface ManagedProvider extends ModelProvider, ManagedRules {
  readonly upstreamModels: readonly { id: string; model: string }[];
  readonly isAutoPopulated?: boolean;
  /** Asked as the signed-in user, with no key of theirs. */
  listModels(): Promise<ProviderModelEntry[]>;
}

/** What of a container's own headers reaches the operator's service: theirs may be trusted there. */
const PASSED = new Set(['content-type', 'content-length', 'accept', 'user-agent']);

async function admitted(rules: ManagedRules, { method, target, body }: AskedRequest) {
  const base = new URL(rules.baseUrl.replace(/\/?$/, '/'));
  const paths = ['chat/completions', 'responses'].map((path) => new URL(path, base).pathname);
  if (method !== 'POST' || target.origin !== base.origin || !paths.includes(target.pathname) || target.search) {
    throw new ContainerRefusal('not_allowed', 'This server provides its models for chat only.');
  }

  if (typeof body?.model !== 'string') {
    throw new ContainerRefusal('not_allowed', 'The request names no model.');
  }

  const hasTools = ['tools', 'functions'].some((field) => Array.isArray(body[field]) && (body[field] as unknown[]).length > 0);
  try {
    return await rules.admit(body.model, hasTools);
  } catch (error) {
    throw new ContainerRefusal('not_allowed', error instanceof Error ? error.message : 'Model access denied');
  }
}

export function managedSecret(rules: ManagedRules): GatewaySecret {
  const origins = [new URL(rules.baseUrl).origin];

  return {
    origins,
    // Nothing is put on before the request was admitted.
    apply: () => {
      throw new ContainerRefusal('not_allowed', 'Model access denied');
    },
    admit: async (request) => {
      const { modelId, headers } = await admitted(rules, request);

      return {
        origins,
        passedHeaders: PASSED,
        modelName: modelId,
        isErrorHidden: true,
        apply: (sent) => {
          for (const [name, value] of Object.entries(headers)) {
            sent[name.toLowerCase()] = value;
          }
        }
      };
    }
  };
}
