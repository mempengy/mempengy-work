// A user's container from joining to leaving: it answers the window calls passed to it, says what runs, saves unsaved work after each run
// and before stopping, and exits with a code that says why.
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { MainFeature } from '../../contrib-host/types';
import { runAsOwner } from '../../ownership';
import { appPaths } from '../../paths';
import { setEventHub } from '../../push';
import type { Sink } from '../../sessions';
import { ISOLATION_VARIABLE } from '../../sandbox/container';
import type { ChatNotice, ControlFrame } from '../protocol';
import { createCalls, type Call } from './calls';
import { ControlConnection } from './connection';
import { ChatNoticeFeed, createClients } from './data';
import { ContainerHub } from './events';
import { EXIT, type ExitCode } from './exit';
import { ghEnvironment, gitEnvironment, proxyEnvironment, startGhRelay, useCommandEnvironment } from './git';
import { openAgentHost, type HostOptions } from './host';
import { ControlSession, Refused } from './session';
import type { ChatChange } from '../../data/types';

export interface ContainerOptions {
  mainFeatures: readonly MainFeature[];
  builtinSkillsDir: string;
  providers?: HostOptions['providers'];
  env?: NodeJS.ProcessEnv;
}

const STATUS_EVERY_MS = 500;
/** Left of a stop's deadline for saving, when what runs has to be cut off. */
const SAVE_MARGIN_MS = 15_000;
const SIGNAL_DEADLINE_MS = 25_000;
const ORPHAN_SAVE_MS = 30_000;

type StopReason = Extract<ControlFrame, { type: 'stop' }>['reason'] | 'orphaned';

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Runs until the container has to end, and says with what exit code. */
export async function runContainer({ env = process.env, ...options }: ContainerOptions): Promise<ExitCode> {
  const hubUrl = env.PENGY_CONTAINER_HUB_URL;
  const joinToken = env.PENGY_JOIN_TOKEN;
  // Gone from the environment before anything can be started from it.
  delete env.PENGY_JOIN_TOKEN;
  if (!hubUrl || !joinToken) {
    console.error('[container] PENGY_CONTAINER_HUB_URL and PENGY_JOIN_TOKEN are needed.');

    return EXIT.refused;
  }

  // The container is the isolation: commands run as they are.
  env[ISOLATION_VARIABLE] = 'container';
  let session: ControlSession;
  try {
    session = await ControlSession.join(hubUrl, joinToken, env.PENGY_IMAGE_VERSION ?? 'dev');
  } catch (error) {
    console.error(`[container] Could not join: ${(error as Error).message}`);
    if (error instanceof Refused) {
      return error.code === 'version' ? EXIT.version : EXIT.refused;
    }

    return EXIT.failed;
  }

  return runAsOwner(session.ownerId, () => serve(session, { ...options, env }));
}

async function serve(session: ControlSession, { env, mainFeatures, builtinSkillsDir, providers }: ContainerOptions & { env: NodeJS.ProcessEnv }) {
  const dataDir = env.PENGY_CONTAINER_DATA ?? join(homedir(), '.pengy-container');
  const workspaceRoot = env.PENGY_WORKSPACE_ROOT ?? join(homedir(), 'workspace');
  const notices = new ChatNoticeFeed();
  const clients = createClients(session);
  let exit: (code: ExitCode) => void;
  const exited = new Promise<ExitCode>((resolve) => (exit = resolve));
  session.onReplaced(() => exit(EXIT.replaced));
  // What is still being saved when a newer container takes over is refused, and nobody waits for it.
  const hearRejection = (error: unknown) => {
    if (!(error instanceof Refused && error.code === 'replaced')) {
      console.error('[container] A failure nobody handled:', error);
    }
  };
  process.on('unhandledRejection', hearRejection);

  // The connection is made first so that whatever the parts below say has somewhere to go; it is opened once they are there.
  let calls: Record<string, Call> = {};
  let isStopping = false;
  const connection = new ControlConnection(session, workspaceRoot, {
    call: async (channel, senderId, args) => {
      const call = calls[channel];
      if (!call) {
        throw new Error(`This container does not answer ${channel}.`);
      }

      return runAsOwner(session.ownerId, () => call(senderId, ...args));
    },
    notice: (topic, payload) => void runAsOwner(session.ownerId, () => hearOf(topic, payload)),
    stop: (reason, deadlineAt) => void leave(reason, deadlineAt),
    welcomed: async (isFirst) => {
      // Whatever was said while there was no connection is read again.
      if (!isFirst) {
        await refresh();
        host.threads.prime(await clients.core.threads.directory());
      }
    }
  });
  setEventHub(new ContainerHub((senderId, channel, payload) => connection.sendEvent(senderId, channel, payload)));

  const paths = appPaths(dataDir, join(dataDir, 'cache'));
  const host = await openAgentHost({ session, clients, notices, paths, workspaceRoot, mainFeatures, builtinSkillsDir, providers });

  const ghSocket = join(dataDir, 'gh.sock');
  const useEnvironment = () =>
    useCommandEnvironment({
      ...gitEnvironment(session, host.gitHosts()),
      ...proxyEnvironment(env.PENGY_OUTGOING_PROXY, session.serverUrl),
      ...ghEnvironment(join(dataDir, 'gh'), ghSocket, host.gitHosts())
    });
  useEnvironment();
  const relay = startGhRelay(session, ghSocket, host.gitHosts);

  const refresh = async () => {
    await host.refreshSetup();
    useEnvironment();
  };
  const hearOf = async (topic: Extract<ControlFrame, { type: 'notice' }>['topic'], payload: unknown) => {
    try {
      if (topic === 'chat') {
        notices.tell(payload as ChatNotice as unknown as ChatChange);
      } else if (topic === 'settings' || topic === 'connectors' || topic === 'extensions') {
        await refresh();
      }
    } catch (error) {
      console.warn(`[container] Could not take up a change to ${topic}: ${(error as Error).message}`);
    }
  };

  const sinks = new Map<string, Sink>();
  const sinkFor = (senderId: string) => {
    let sink = sinks.get(senderId);
    if (!sink) {
      sink = { send: (delta) => connection.sendEvent(senderId, 'chat:delta', delta), alive: () => true };
      sinks.set(senderId, sink);
    }

    return sink;
  };
  calls = createCalls(host.callDeps, sinkFor);
  host.features.registerIpc((channel, listener) => {
    calls[channel] = (senderId, ...args) => listener({ sender: senderId } as never, ...args);
  }, host.privilegedIpc);

  const runningChats = () => host.threads.cachedIds().filter((id) => ['running', 'approval'].includes(host.sessions.statusOf(id) ?? ''));
  const runningJobs = () =>
    host.threads
      .cachedIds()
      .flatMap((id) => host.jobs.list(id))
      .filter((job) => job.status === 'running').length;
  const isBusy = () =>
    host.runs.runs.hasPendingWork() ||
    host.threads.cachedIds().some((id) => host.sessions.statusOf(id) === 'running') ||
    runningJobs() > 0 ||
    host.features.isBusy();

  /** Saves what changed. Returns what could not be saved, in words for the person. */
  let saving: Promise<string[]> = Promise.resolve([]);
  const save = (signal?: AbortSignal) => {
    saving = saving.then(async () => {
      try {
        const failures = await host.keeper.saveAll(signal);
        await host.archives.sendSkillChanges();

        return failures;
      } catch (error) {
        return [(error as Error).message];
      }
    });

    return saving;
  };
  const saveAfterRun = async (chatId: string) => {
    const project = await host.projects.projectOf(chatId);
    if (project) {
      host.keeper.markUnsaved(project.id);
    }

    for (const failure of await save()) {
      host.sessions.emit(chatId, { type: 'workspace_status', phase: 'failed', detail: failure, at: Date.now() });
    }
  };
  host.bus.on('turnEnded', ({ threadId }) => void saveAfterRun(threadId).catch((error: unknown) => console.warn('[container] Saving failed:', error)));

  const report = () =>
    connection.sendStatus({
      runningChats: runningChats(),
      runningJobs: runningJobs(),
      waitingTimers: host.features.isBusy() ? 1 : 0,
      unsavedProjects: host.keeper.unsavedProjects
    });

  /** Lets what runs finish until the deadline, saves, and ends. A newer container's arrival saves nothing: its state is the newer. */
  async function leave(reason: StopReason, deadlineAt: number): Promise<void> {
    if (reason === 'replaced') {
      session.replaced();

      return;
    }

    if (isStopping) {
      return;
    }

    isStopping = true;
    const deadline = new AbortController();
    const timer = setTimeout(() => deadline.abort(), Math.max(0, deadlineAt - Date.now()));
    const margin = Math.min(SAVE_MARGIN_MS, Math.max(0, deadlineAt - Date.now()) / 2);
    const finish = async () => {
      while (isBusy() && Date.now() < deadlineAt - margin) {
        await sleep(50);
      }

      for (const chatId of runningChats()) {
        host.runs.runs.stop(chatId);
      }

      await host.jobs.killAll();
      await host.runs.runs.close();
      const failures = await save(deadline.signal);
      report();
      await connection.flush(Math.max(0, Math.min(2000, deadlineAt - Date.now())));
      for (const failure of failures) {
        console.error(`[container] ${failure}`);
      }

      return failures.length ? EXIT.unsaved : EXIT.stopped;
    };
    const overdue = new Promise<ExitCode>((resolve) => deadline.signal.addEventListener('abort', () => setTimeout(() => resolve(EXIT.unsaved), 2000)));
    const code = await Promise.race([
      finish().catch((error: unknown): ExitCode => {
        console.error('[container] Stopping failed:', error);

        return EXIT.failed;
      }),
      overdue
    ]);
    clearTimeout(timer);
    exit(reason === 'orphaned' && code === EXIT.stopped ? EXIT.orphaned : code);
  }

  const onSignal = () => void leave('shutdown', Date.now() + SIGNAL_DEADLINE_MS);
  process.on('SIGTERM', onSignal);
  process.on('SIGINT', onSignal);
  const watch = setInterval(() => {
    report();
    if (connection.disconnectedFor > session.orphanExitMs && !isBusy()) {
      void leave('orphaned', Date.now() + ORPHAN_SAVE_MS);
    }
  }, STATUS_EVERY_MS);

  connection.open();
  report();
  const code = await exited;

  clearInterval(watch);
  process.off('SIGTERM', onSignal);
  process.off('SIGINT', onSignal);
  connection.close();
  relay.close();
  await Promise.race([host.close(), sleep(5000)]);

  return code;
}
