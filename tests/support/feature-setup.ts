// Sets one feature up for one user, as a user's container does, so a test can have two side by side in one process. They share the
// folders and database files of one installation; what keeps them apart is that each is set up and used as its own user.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createFeatureHost, type HostDeps } from '@mempengy/core/contrib-host/host';
import type { FeatureContext, FeatureRuntime, MainFeature } from '@mempengy/core/contrib-host/types';
import { runAsOwner } from '@mempengy/core/ownership';
import { channelOf, type ContribEvent } from '@mempengy/shared/contrib';
import { openFeatureDatabases } from './db-fixture';

export interface SetUp {
  context: FeatureContext;
  runtime: FeatureRuntime & { isBusy?(): boolean };
  /** What the feature told this user's windows. */
  events: ContribEvent[];
  /** Runs work as this user. */
  run<Result>(work: () => Result): Result;
  /** Calls a method of the feature's contract, as this user's window does. */
  call<Result = unknown>(method: string, ...args: unknown[]): Promise<Result>;
  close(): Promise<void>;
}

/** An installation on disk: `setUp` gives one user's set-up of a feature in it, as often as asked. */
export function installation() {
  const directory = mkdtempSync(join(tmpdir(), 'pengy-feature-setup-'));

  return {
    directory,
    async setUp(ownerId: string, feature: MainFeature, more: Partial<HostDeps> = {}): Promise<SetUp> {
      const run = <Result>(work: () => Result) => runAsOwner(ownerId, work);
      const events: ContribEvent[] = [];
      let context!: FeatureContext;
      let runtime!: SetUp['runtime'];
      const deps: HostDeps = {
        settingsDir: join(directory, 'config'),
        dataDir: join(directory, 'data'),
        cacheDir: join(directory, 'cache'),
        openDatabase: openFeatureDatabases(join(directory, 'databases')),
        chat: (id) => ({ id, mode: 'work', title: id }),
        resourceIdOf: (id) => id,
        rootOf: () => null,
        spawnIsolated: () => {
          throw new Error('This test starts no programs.');
        },
        astGrep: async () => null,
        invalidateAgents: () => undefined,
        windowOfSender: () => undefined,
        send: (event) => events.push(event),
        ...more
      };
      const watched: MainFeature = {
        ...feature,
        setup: async (given) => {
          context = given;
          runtime = await feature.setup!(given);

          return runtime;
        }
      };
      const host = await run(() => createFeatureHost([watched], deps));
      if (!runtime) {
        throw new Error(`${feature.manifest.id} could not be set up.`);
      }

      const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
      host.registerIpc((channel, listener) => void handlers.set(channel, listener));

      return {
        context,
        runtime,
        events,
        run,
        call: <Result>(method: string, ...args: unknown[]) =>
          run(async () => (await handlers.get(channelOf(feature.manifest.id, method))!(null, ...args)) as Result),
        close: () => run(() => host.dispose())
      };
    }
  };
}
