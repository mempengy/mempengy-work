/** What a `contrib/<feature>/main.ts` is given, and what it gives back. Features import their types from here. */
import type { StructuredToolInterface } from '@langchain/core/tools';
import type { Contract, FeatureManifest } from '../../shared/contrib';
import type { ThreadMode } from '../../shared/events';
import type { ModelProfile } from '../agent/profiles';
import type { ModelProvider } from '../agent/providers';
import type { RunHooks, RunOverrides } from '../run-hooks';
import type { SandboxHandle } from '../sandbox';
import type { SearchService } from '../search';

export type { SandboxHandle };

export interface FeatureContext {
  /** The feature's own settings file, so it needs no field in the app's `Settings`. */
  settings: {
    read<Value extends object>(defaults: Value): Value;
    write(value: object): void;
  };
  /**
   * A folder for what belongs to chats; "Clear data" empties it with the history, and export and import carry its files.
   * A file may therefore come from someone else's export: validate what you read. Created when first asked for.
   */
  dataDir(): string;
  /** The chat with this id, or undefined when there is none. Check ids that come from the window with it. */
  chat(threadId: string): { id: string; mode: ThreadMode; title: string } | undefined;
  /** The chat that owns what this one works on: its own id, or for a side chat or helper the chat it shares documents with. */
  resourceIdOf(threadId: string): string;
  /** The folder the chat works in, or null when it cannot be found. */
  rootOf(threadId: string): string | null;
  /** Sends one of the contract's events to every window. */
  push<Api, Events, Name extends keyof Events & string>(contract: Contract<Api, Events>, name: Name, payload: Events[Name]): void;
  /** Starts a program with stdin and stdout open, in the sandbox the chats' shell commands use but with no network, and the folder as its working directory. */
  spawnIsolated(cwd: string, command: string): SandboxHandle;
  /** The app's structural code search (ast-grep), or null when it does not work on this machine. */
  astGrep: SearchService['astGrep'];
  /** Call after a change to which tools the feature offers, so the next run builds its agent again. */
  invalidateAgents(): void;
}

export type FeatureHandlers<Api> = {
  [Method in keyof Api]: Api[Method] extends (...args: infer Args) => infer Result ? (...args: Args) => Result | Promise<Result> : never;
};

export interface FeatureIpc {
  id: string;
  handlers: Record<string, (...args: unknown[]) => unknown>;
}

/** The handlers of a contract; a missing or mistyped one is a compile error. */
export const implement = <Api, Events>(contract: Contract<Api, Events>, handlers: FeatureHandlers<Api>): FeatureIpc => ({
  id: contract.id,
  handlers: handlers as unknown as FeatureIpc['handlers']
});

/**
 * A feature's hooks may change the model, add to the prompt and make a chat stricter. They cannot loosen its permission,
 * give it a role, or turn off its folder snapshots: those belong to the core.
 */
export type FeatureHooks = Omit<RunHooks, 'options' | 'takeMessage' | 'beforeMessage' | 'onComment'> & {
  options?: (threadId: string) => Pick<RunOverrides, 'model' | 'promptExtra' | 'permissionCap'> | undefined;
};

export interface FeatureRuntime {
  /** Read every time an agent is built. Each tool needs an entry in the manifest's `tools`. */
  tools?: () => StructuredToolInterface[];
  hooks?: FeatureHooks;
  ipc?: FeatureIpc;
  onThreadDeleted?: (threadId: string) => void | Promise<void>;
  /** A chat was forked: copy what you keep for it. Side chats share the original's documents and are not forks. */
  onThreadForked?: (fromThreadId: string, toThreadId: string) => void | Promise<void>;
  /** The app is quitting. Called before the database closes. */
  onQuit?: () => void;
}

export interface MainFeature {
  manifest: FeatureManifest;
  /** Asked before anything else is made, because settings need to know every provider. */
  providers?: () => ModelProvider[];
  profiles?: readonly ModelProfile[];
  setup?: (context: FeatureContext) => FeatureRuntime;
}
