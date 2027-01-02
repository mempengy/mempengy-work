// The features' side of the control plane, for one user: `controlSetup` of each, and the window calls it answers.
import { channelOf, type ContribEvent } from '@mempengy/shared/contrib';
import type { ContentHit } from '@mempengy/shared/ipc/chats';
import { openDataHalf } from '../../contrib-host/data-half';
import type { FeatureDatabases } from '../../contrib-host/feature-databases';
import { blobsOfOwner, boundTo, type RunAsHostOwner } from '../../contrib-host/owner-binding';
import type { ControlContext, ControlHalf, FeatureSkills, MainFeature } from '../../contrib-host/types';
import type { FrameServer } from '../../frame-scheme';
import type { TextFiles } from '../../json-file';
import { runAsOwner } from '../../ownership';
import type { BlobStore } from '../../storage';

export interface ControlFeatureParts {
  ownerId: string;
  features: readonly MainFeature[];
  databases: FeatureDatabases;
  /** Where every user's files are, counted against their limit. */
  rootBlobs: BlobStore;
  /** The sandboxed pages of the user's features. */
  frames: FrameServer;
  /** Each feature's own settings document (`<id>.json`), backed directly by `UserDocuments`. */
  settingsOf: (featureId: string) => ControlContext['settings'];
  /** Auxiliary small feature documents (e.g. scratchpad notes), backed directly by `UserDocuments`. */
  files: TextFiles;
  core: NonNullable<ControlContext['core']>;
  skills: FeatureSkills;
  fetch: typeof fetch;
  secretsOf: (feature: string) => ControlContext['secrets'];
  gitHosting?: ControlContext['gitHosting'];
  /** To every window of the user's. */
  send: (event: ContribEvent) => number;
  /** Opens a page in the person's browser, when the server can ask a window to. */
  openExternal: (url: string) => void;
}

interface Opened {
  id: string;
  half: ControlHalf;
  hasCoreStores: boolean;
}

/**
 * Reads a chat and those it is under into the directory, which is what a feature asks without waiting. A chat of this user's that was
 * not read counts as nobody's.
 */
async function readChat(threads: NonNullable<ControlContext['core']>['threads'], threadId: string): Promise<void> {
  const seen = new Set<string>();
  let current: string | null | undefined = threadId;
  while (current && !seen.has(current)) {
    seen.add(current);
    const chat = await threads.get(current);
    current = chat?.parentId;
  }
}

function contextFor(parts: ControlFeatureParts, id: string, connected: { operations: unknown; client: unknown } | undefined, hasCoreStores: boolean) {
  const { ownerId, core } = parts;
  const run: RunAsHostOwner = (work) => runAsOwner(ownerId, work);
  const settingsFile = parts.settingsOf(id);
  const canSee = (threadId: string) => core.threads.isVisibleToCaller(threadId);
  const assertChat = (threadId: string) => {
    if (!canSee(threadId)) {
      throw new Error('Chat not found');
    }
  };

  const context: ControlContext = {
    settings: settingsFile,
    files: parts.files,
    fetch: parts.fetch,
    frames: parts.frames,
    secrets: parts.secretsOf(id),
    gitHosting: parts.gitHosting,
    dataClient: <Families>(operations: unknown): Families => {
      if (connected?.operations !== operations) {
        throw new Error(`${id} did not declare these operations.`);
      }

      return connected!.client as Families;
    },
    chat: boundTo(run, (threadId: string) => {
      const cached = canSee(threadId) ? core.threads.cached(threadId) : undefined;

      return cached ? { id: cached.id, mode: cached.mode, title: cached.title } : undefined;
    }),
    isOwnChat: boundTo(run, canSee),
    assertChat: boundTo(run, assertChat),
    resourceIdOf: boundTo(run, (threadId: string) => core.threads.cachedResourceThreadId(threadId)),
    skills: parts.skills,
    openExternal: boundTo(run, parts.openExternal),
    personaName: boundTo(run, () => core.settings.public().profile.personaName),
    push: (contract, name, payload) => run(() => parts.send({ feature: contract.id, name, payload })),
    ...(hasCoreStores ? { core } : {})
  };

  return context;
}

interface Registration {
  run: RunAsHostOwner;
  threads: ControlFeatureParts['core']['threads'];
}

type Handle = (channel: string, listener: (senderId: string, ...args: unknown[]) => unknown) => void;

/** One half's channels. A call naming a chat that is not the caller's is refused. */
function registerHalf({ ipc }: Opened['half'], handle: Handle, { run, threads }: Registration): void {
  for (const [method, handler] of Object.entries(ipc?.handlers ?? {})) {
    handle(channelOf(ipc!.id, method), (_senderId, ...args) =>
      run(async () => {
        for (const position of ipc!.chats?.[method] ?? []) {
          const threadId = args[position];
          if (typeof threadId !== 'string') {
            continue;
          }

          await readChat(threads, threadId);
          if (!threads.isVisibleToCaller(threadId)) {
            throw new Error('Chat not found');
          }
        }

        return handler(...args);
      })
    );
  }
}

export async function createControlFeatureHost(parts: ControlFeatureParts) {
  const { ownerId, features, databases, rootBlobs } = parts;
  const run: RunAsHostOwner = (work) => runAsOwner(ownerId, work);
  const opened: Opened[] = [];
  for (const {
    manifest: { id, capabilities = [] },
    dataHalf,
    controlSetup,
    controlPages
  } of features) {
    if (!controlSetup && !controlPages) {
      continue;
    }

    const hasCoreStores = capabilities.includes('core-stores');
    const half = await run(async () => {
      const connected = dataHalf
        ? await openDataHalf(id, dataHalf, {
            ownerId,
            openView: (featureId, migrations) => databases.viewFor(ownerId, featureId, migrations),
            blobs: blobsOfOwner(run, rootBlobs.scope(`contrib:${id}`))
          })
        : undefined;

      const context = contextFor(parts, id, connected, hasCoreStores);
      controlPages?.(context);

      return controlSetup?.(context) ?? {};
    });
    opened.push({ id, half, hasCoreStores });
  }

  return {
    async dispose(): Promise<void> {
      for (const { half } of opened) {
        await run(async () => half.dispose?.());
      }
    },
    /** Gives `handle` each feature channel this side answers. A call naming a chat that is not the caller's is refused. */
    registerIpc(handle: Handle): void {
      for (const { half } of opened) {
        registerHalf(half, handle, { run, threads: parts.core.threads });
      }
    },
    async isNameTaken(name: string): Promise<boolean> {
      for (const { half } of opened) {
        if (await run(async () => half.isNameTaken?.(name))) {
          return true;
        }
      }

      return false;
    },
    async search(query: string, limit: number): Promise<ContentHit[]> {
      const hits: ContentHit[] = [];
      for (const { half } of opened) {
        hits.push(...((await run(async () => half.search?.(query, limit))) ?? []));
      }

      return hits;
    }
  };
}
