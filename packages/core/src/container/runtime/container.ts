// A user's container from joining to leaving: it answers the window calls passed to it, says what runs, saves unsaved work after each run
// and before stopping, and exits with a code that says why.
import type { Readable } from 'node:stream';
import { carryingLend } from '../../chat-lends';
import { runWithCallSignal } from '../../call-signal';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { MainFeature } from '../../contrib-host/types';
import { runAsOwner } from '../../ownership';
import { appPaths } from '../../paths';
import { setEventHub } from '../../push';
import type { Sink } from '../../sessions';
import { ISOLATION_VARIABLE } from '../../sandbox/container';
import { FILE_PART_CHANNEL, PREPARE_CHAT_CHANNEL, type ChatNotice, type ClientBridgeSnapshot, type ControlFrame } from '../protocol';
import { ContainerClientBridge } from './client-bridge';
import { watchActivity } from './activity';
import type { Call } from '../../ipc/call';
import { createWorkingHandlers } from '../../ipc/working';
import { ControlConnection } from './connection';
import { ChatNoticeFeed, createClients } from './data';
import { ContainerHub } from './events';
import { EXIT, type ExitCode } from './exit';
import { openAgentHost, type AgentHost, type HostOptions } from './host';
import { filePartCall } from './downloads';
import { openCommandEnvironment } from './environment';
import { createLeaving } from './leaving';
import { ControlSession, Refused } from './session';
import { TunnelDialer, type TunnelDirective } from './tunnels';
import type { ChatChange } from '../../data/types';

export interface ContainerOptions {
  /** Where the join token is read from; standard input when left out. */
  input?: Readable;
  mainFeatures: readonly MainFeature[];
  builtinSkillsDir: string;
  providers?: HostOptions['providers'];
  env?: NodeJS.ProcessEnv;
}

const STATUS_EVERY_MS = 500;
const SIGNAL_DEADLINE_MS = 25_000;
const ORPHAN_SAVE_MS = 30_000;
const CLOSE_MS = 5000;

type StopReason = Extract<ControlFrame, { type: 'stop' }>['reason'] | 'orphaned';
type NoticeTopic = Extract<ControlFrame, { type: 'notice' }>['topic'];

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function firstLine(input: Readable): Promise<string> {
  let text = '';
  for await (const chunk of input) {
    text += String(chunk);
    if (text.includes('\n')) {
      break;
    }
  }

  return text.split('\n')[0].trim();
}

/** Runs until the container has to end, and says with what exit code. */
export async function runContainer({ env = process.env, ...options }: ContainerOptions): Promise<ExitCode> {
  const hubUrl = env.PENGY_CONTAINER_HUB_URL;
  // From standard input and not a variable: a variable stays readable in /proc for as long as the process runs.
  const joinToken = await firstLine(options.input ?? process.stdin);
  if (!hubUrl || !joinToken) {
    console.error('[container] PENGY_CONTAINER_HUB_URL and a join token on standard input are needed.');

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

/** Calls that change skills, plugins or marketplaces here, which are kept only once the control plane has them. */
const CHANGES_EXTENSIONS = new Set([
  'skills:installGithub',
  'plugins:install',
  'plugins:inspect',
  'plugins:addMarketplace',
  'plugins:refreshMarketplace',
  'plugins:removeMarketplace'
]);

const STATUS_EVENTS = new Set(['run_start', 'run_end', 'interrupt', 'decision']);

/** The windows' calls the container answers, the features' among them. */
function answerWindows(host: AgentHost, connection: ControlConnection, onStatusChange: () => void): Record<string, Call> {
  // Every window of the user's is told what happens in their chats. A window may have asked to be told while no container was
  // there, so one that attached is not something this container can know.
  const sink: Sink = {
    send: (delta) => {
      connection.sendEvent(null, 'chat:delta', delta);
      if (delta.item.kind === 'event' && STATUS_EVENTS.has(delta.item.event.type)) {
        onStatusChange();
      }
    },
    alive: () => true
  };
  host.sessions.attach(sink);
  const sinkFor = () => sink;

  const calls = createWorkingHandlers({ ...host.callDeps, sinkFor }, (handle) => host.features.registerIpc(handle, host.privilegedIpc));

  calls[FILE_PART_CHANNEL] = filePartCall(host.callDeps.files);
  calls[PREPARE_CHAT_CHANNEL] = async (_senderId, threadId) => {
    await host.sessions.assertOwned(threadId as string);
    await host.projects.rootOf(threadId as string);
  };

  return Object.fromEntries(
    Object.entries(calls).map(([channel, call]): [string, Call] => [
      channel,
      CHANGES_EXTENSIONS.has(channel)
        ? async (senderId, ...args) => {
            const answer = await call(senderId, ...args);
            await host.archives.sendChanges();

            return answer;
          }
        : call
    ])
  );
}

/** What still waits to be saved when a newer container takes over is refused, and nobody waits for it. */
const hearRejection = (error: unknown) => {
  if (!(error instanceof Refused && error.code === 'replaced')) {
    console.error('[container] A failure nobody handled:', error);
  }
};

/** The parts of the running container, and what the control plane says to it. */
async function open(session: ControlSession, { env, mainFeatures, builtinSkillsDir, providers }: ContainerOptions & { env: NodeJS.ProcessEnv }) {
  const dataDir = env.PENGY_CONTAINER_DATA ?? join(homedir(), '.pengy-container');
  const workspaceRoot = env.PENGY_WORKSPACE_ROOT ?? join(homedir(), 'workspace');
  const notices = new ChatNoticeFeed();
  const clients = createClients(session);
  // The connection is made first so that whatever the parts below say has somewhere to go; it is opened once they are there.
  let calls: Record<string, Call> = {};
  let onStop: (reason: StopReason, deadlineAt: number) => void = () => undefined;
  let onStatusChange: () => void = () => undefined;
  let onTunnel: (directive: TunnelDirective) => void = () => undefined;
  let clientBridge: ContainerClientBridge | undefined;
  const connection = new ControlConnection(session, workspaceRoot, {
    call: async (channel, senderId, args, { signal, lentModel }) => {
      const call = calls[channel];
      if (!call) {
        throw new Error(`This container does not answer ${channel}.`);
      }

      const answer = () => runAsOwner(session.ownerId, () => call(senderId, ...args));

      return runWithCallSignal(signal, () => carryingLend(lentModel, answer));
    },
    notice: (topic, payload) => void runAsOwner(session.ownerId, () => hearOf(topic, payload)),
    stop: (reason, deadlineAt) => onStop(reason, deadlineAt),
    tunnel: (directive) => onTunnel(directive),
    clientAnswer: (frame) => clientBridge?.receiveAnswer(frame),
    disconnected: () => clientBridge?.failAll('The connection to the control plane dropped before the Desktop action completed.'),
    welcomed: async (isFirst) => {
      // Whatever was said while there was no connection is read again.
      if (!isFirst) {
        await refresh();
        host.threads.prime(await clients.core.threads.directory());
      }
    }
  });
  clientBridge = new ContainerClientBridge({
    sendClientCall: (call) => connection.sendClientCall(call),
    sendClientCancel: (id) => connection.sendClientCancel(id)
  });
  setEventHub(new ContainerHub((senderId, channel, payload) => connection.sendEvent(senderId, channel, payload)));

  const paths = appPaths(dataDir, join(dataDir, 'cache'));
  const host = await openAgentHost({ session, clients, notices, paths, workspaceRoot, mainFeatures, builtinSkillsDir, providers, clientBridge });
  const environment = openCommandEnvironment(session, {
    dataDir,
    proxy: env.PENGY_OUTGOING_PROXY,
    hosts: host.gitHosts
  });
  const refresh = async () => {
    await host.refreshSetup();
    environment.apply();
  };

  const hearOf = async (topic: NoticeTopic, payload: unknown) => {
    try {
      if (topic === 'chat') {
        notices.tell(payload as ChatNotice as unknown as ChatChange);
      } else if (topic === 'setup') {
        await refresh();
      } else if (topic === 'client') {
        clientBridge?.applySnapshot(payload as ClientBridgeSnapshot | undefined);
      }
    } catch (error) {
      console.warn(`[container] Could not take up a change to ${topic}: ${(error as Error).message}`);
    }
  };

  calls = answerWindows(host, connection, () => onStatusChange());
  const tunnels = new TunnelDialer({ session, listeningPorts: (threadId) => host.callDeps.jobs.listeningPorts(threadId) });
  onTunnel = (directive) => void tunnels.open(directive).catch(() => undefined);

  return {
    host,
    connection,
    environment,
    tunnels,
    onStop: (handler: typeof onStop) => (onStop = handler),
    onStatusChange: (handler: typeof onStatusChange) => (onStatusChange = handler)
  };
}

async function serve(session: ControlSession, options: ContainerOptions & { env: NodeJS.ProcessEnv }): Promise<ExitCode> {
  let exit: (code: ExitCode) => void;
  const exited = new Promise<ExitCode>((resolve) => (exit = resolve));
  session.onReplaced(() => exit(EXIT.replaced));
  process.on('unhandledRejection', hearRejection);

  const { host, connection, environment, tunnels, onStop, onStatusChange } = await open(session, options);
  const activity = watchActivity(host);
  const leave = createLeaving(host, activity, connection);
  let isLeaving = false;
  const stop = async (reason: StopReason, deadlineAt: number) => {
    // A newer container's arrival saves nothing: its state is the newer.
    if (reason === 'replaced') {
      session.replaced();
    } else if (!isLeaving) {
      isLeaving = true;
      const code = await leave(deadlineAt);
      exit(reason === 'orphaned' && code === EXIT.stopped ? EXIT.orphaned : code);
    }
  };

  onStop((reason, deadlineAt) => void stop(reason, deadlineAt));
  const onSignal = () => void stop('shutdown', Date.now() + SIGNAL_DEADLINE_MS);
  process.on('SIGTERM', onSignal);
  process.on('SIGINT', onSignal);
  const report = () => connection.sendStatus(activity.status());
  onStatusChange(report);
  const watch = setInterval(() => {
    report();
    if (connection.disconnectedFor > session.orphanExitMs && !activity.isBusy()) {
      void stop('orphaned', Date.now() + ORPHAN_SAVE_MS);
    }
  }, STATUS_EVERY_MS);
  connection.open();
  report();
  const code = await exited;

  clearInterval(watch);
  process.off('SIGTERM', onSignal);
  process.off('SIGINT', onSignal);
  connection.close();
  tunnels.close();
  activity.close();
  environment.close();
  await Promise.race([host.close(), sleep(CLOSE_MS)]);

  return code;
}
