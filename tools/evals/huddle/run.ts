/**
 * Runs one huddle task on the real agent (AgentService, RunCoordinator, HuddleService, the artifact and huddle tools) in a fresh
 * in-memory database, with the task's starting document as the chat's document. The model is the only thing swapped in.
 * Setups: `solo` is an ordinary chat with the request; `hub` is a huddle where members speak only through the facilitator;
 * `threads` is the default huddle, where members talk to each other directly.
 */
import { DatabaseClaims } from '@mempengy/core/data/database/claims';
import type { HuddleEvent } from '@mempengy/shared/features/huddle/common/events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { BaseLanguageModel } from '@langchain/core/language_models/base';
import { AgentService } from '@mempengy/core/agent/service';
import { artifactTools } from '@mempengy/core/agent/tools/artifact-tools';
import { askTools } from '@mempengy/core/agent/tools/ask-tools';
import { huddleTools } from '@mempengy/features/huddle/server/tools';
import { toolGroupTools } from '@mempengy/core/agent/tool-groups';
import { contextLimit } from '@mempengy/core/agent/context';
import { modelInfo, profileFor } from '@mempengy/core/agent/profiles';
import { openStores } from '../../../tests/support/stores';
import { ArtifactStore } from '@mempengy/core/artifacts';
import { ClaimStore } from '@mempengy/core/claims';
import { DatabaseComments } from '@mempengy/core/data/database/comments';
import { huddleAgentExtension } from '@mempengy/features/huddle/server/agent-extension';
import { huddleRunHooks } from '@mempengy/features/huddle/server/run-hooks';
import { HuddleService, type HuddleOptions } from '@mempengy/features/huddle/server/service';
import { RunCoordinator, type RunDeps } from '@mempengy/core/runs';
import { SessionStore } from '@mempengy/core/sessions';
import { agentActor, agentIdOf, type Actor } from '@mempengy/shared/actor';
import { PRESET_HATS, THREAD_MESSAGE_LIMIT, type Hat } from '@mempengy/shared/features/huddle/common/hats';
import type { AgentEvent } from '@mempengy/shared/events';
import type { AppModels } from '../code/models';
import { Meter, sumUsage } from '../code/meter';
import { hatsOf, startingDocument, type HuddleTask } from './tasks';
import { newHuddleStore } from '../../../tests/support/huddle-db';

export type Setup = 'solo' | 'hub' | 'threads';
export const SETUPS: Setup[] = ['solo', 'hub', 'threads'];

/** The switches each huddle setup runs with. Solo has no huddle. */
export const SETUP_OPTIONS: Record<Exclude<Setup, 'solo'>, HuddleOptions> = {
  threads: { directThreads: true, blindRound: true, threadLimit: THREAD_MESSAGE_LIMIT },
  hub: { directThreads: false, blindRound: true, threadLimit: THREAD_MESSAGE_LIMIT }
};

/** One message on the floor of a huddle, with the name of who wrote it. */
export interface FloorPost {
  name: string;
  body: string;
}

export interface HuddleRun {
  task: string;
  model: string;
  setup: Setup;
  rep: number;
  /** done: the run finished (solo) or the huddle ended. stalled: nothing ran but the huddle did not end. timeout: the time limit. error: a run failed. */
  ended: 'done' | 'stalled' | 'timeout' | 'error';
  error?: string;
  seconds: number;
  /** The document after the run, as markdown. */
  document: string;
  /** The chat's final answer: the summary for a huddle, the answer for a solo chat. */
  summary: string;
  /** The floor's posts, oldest first. Empty for solo. */
  floor: FloorPost[];
  /** Each member's posts on the floor, in order. Replies inside threads are not on the floor. */
  members: { name: string; posts: string[] }[];
  modelCalls: number;
  inputTokens: number;
  outputTokens: number;
  at: string;
}

export interface HuddleRunOptions {
  model: string;
  resolveModel: (id: string) => Promise<BaseLanguageModel> | BaseLanguageModel;
  facts?: Pick<AppModels, 'contextLimit' | 'seesImages' | 'takesImagesInToolResults'>;
  rep?: number;
  /** Stop a run after this long. */
  timeoutMs?: number;
  /** Stop waiting once nothing has run for this long. */
  idleMs?: number;
}

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

function createStores() {
  const { appDb, db, threads, transcripts } = openStores();
  const artifacts = new ArtifactStore(appDb);
  const comments = new DatabaseComments(appDb);
  const huddles = newHuddleStore(db);
  const claims = new ClaimStore(new DatabaseClaims(appDb), (actor) => {
    const member = huddles.member(agentIdOf(actor) ?? '');

    return member ? member.name : 'a member';
  });

  return { threads, transcripts, artifacts, comments, huddles, claims };
}

interface AgentParts {
  profile: ReturnType<typeof profileFor>;
  windowOf: (id: string) => number;
  options: HuddleRunOptions;
  spill: string;
  meter: Meter;
  /** The huddle service is made after the agent, so it is read when needed. */
  currentHuddle: () => HuddleService | undefined;
  canHatch?: boolean;
}

const huddleToolsFor = (service: HuddleService | undefined, canHatch = false) => (service ? huddleTools(service, { hatch: canHatch }) : []);

function createAgent({ threads, artifacts, comments, huddles, claims }: ReturnType<typeof createStores>, parts: AgentParts) {
  const { profile, windowOf, options, spill, meter, currentHuddle, canHatch } = parts;
  const actorOf = (id: string): Actor => (huddles.member(id) ? agentActor(id) : 'persona');

  return new AgentService({
    profileFor: () => profile,
    ...(options.facts ? { seesImages: options.facts.seesImages, takesImagesInToolResults: options.facts.takesImagesInToolResults } : {}),
    resolveModel: options.resolveModel,
    callbacks: [meter],
    tools: () => [
      ...artifactTools(artifacts, comments, {
        resourceThreadId: (id) => threads.cachedResourceThreadId(id),
        actorOf,
        claims: {
          store: claims,
          areRequired: (id) => !!huddles.active(id),
          changed: (id) => {
            const hat = huddles.active(id);
            if (hat) {
              currentHuddle()?.publish(hat.id);
            }
          }
        }
      }),
      ...huddleToolsFor(currentHuddle(), canHatch),
      ...askTools(),
      ...toolGroupTools()
    ],
    contextLimit: (id) => windowOf(id),
    spillDir: spill,
    // No budget: the eval's own time limit ends a huddle that goes on.
    extension: huddleAgentExtension(() => undefined)
  });
}

/** What every huddle here has in common. No budget is counted. */
const evalHuddle = { usage: () => 0, personaName: () => 'Pengy' };

/** Nobody answers the experts here: every question is left to the one who asked, or the huddle would wait for ever. */
const skipQuestions = (currentHuddle: () => HuddleService | undefined) => (id: string, ev: HuddleEvent) => {
  if (ev.type === 'huddle_state' && ev.huddle?.questions.length) {
    const answers = ev.huddle.questions.map((question) => ({ id: question.id, selected: [], isSkipped: true }));
    setImmediate(() => currentHuddle()?.answerQuestions(id, answers));
  }
};

/** What an eval may change about the world it runs in. */
export interface WorldExtras {
  /** The facilitator may define its own experts, as the app allows by default. */
  canHatch?: boolean;
  /** Sees each event first. True when it dealt with an approval or a question itself, so the world does not approve or skip it. */
  handleEvent?: (threadId: string, event: AgentEvent) => boolean;
}

/** The app's own services over a fresh in-memory database, with the model swapped in. */
export function createWorld(setup: Setup, options: HuddleRunOptions, folders: { dir: string; spill: string }, extras: WorldExtras = {}) {
  const { dir, spill } = folders;
  const meter = new Meter([options.model]);
  const stores = createStores();
  const { threads, transcripts, artifacts, comments, huddles, claims } = stores;
  const sessions = new SessionStore(threads, transcripts);
  const windowOf = (id: string) => options.facts?.contextLimit(id) ?? contextLimit(id);
  const profile = profileFor(modelInfo(options.model, windowOf(options.model)));
  // The last answer of each chat's latest run: the summary of a huddle is the facilitator's last answer.
  const runText = new Map<string, string>();
  const lastAnswer = new Map<string, string>();
  const hatOf = (id: string): Hat | undefined => PRESET_HATS.find((hat) => hat.id === id);

  let service: HuddleService | undefined;
  const huddleHooks = huddleRunHooks({
    huddles,
    threads,
    hatOf,
    hatsOf: () => PRESET_HATS,
    defaultPermission: () => 'auto',
    personaName: () => 'Pengy',
    service: () => service,
    addressing: () => undefined
  });
  const agent = createAgent(stores, { profile, windowOf, options, spill, meter, currentHuddle: () => service, canHatch: extras.canHatch });

  const onEvent = (id: string, ev: AgentEvent) => {
    const isHandled = extras.handleEvent?.(id, ev) ?? false;
    if (ev.type === 'run_start') {
      runText.set(id, '');
    } else if (ev.type === 'token' && !ev.ns.length) {
      runText.set(id, (runText.get(id) ?? '') + ev.text);
    } else if (ev.type === 'run_end') {
      lastAnswer.set(id, runText.get(id) ?? '');
    }
    // The eval has no one to ask: it approves what the agent asks to do, and skips questions.
    else if (ev.type === 'interrupt' && !isHandled) {
      setImmediate(() =>
        runs.resume(
          id,
          ev.requests.map(() => ({ type: 'approve' as const }))
        )
      );
    } else if (ev.type === 'ask' && !isHandled) {
      setImmediate(() => runs.answer(id, ev.callId, null));
    }

    huddleHooks.onEvent?.(id, ev);
  };

  const deps: RunDeps = {
    settings: { activeModel: options.model, helperFor: () => '', permissionMode: 'auto', sandbox: { enabled: true, network: false } },
    threads,
    transcripts,
    sessions,
    agent,
    networkApprovals: { allow: () => {} },
    attachments: { resolve: (attachment: unknown) => attachment, content: async (text: string) => text },
    jobs: { finished: () => [], markTold: () => {} },
    projects: {
      projectOf: () => undefined,
      allowCommand: () => {},
      foldersOf: () => ({ folders: [], missing: [], readOnly: false }),
      rootOf: () => dir,
      instructionsOf: () => ''
    },
    tracker: { snapshot: () => {} },
    snapshots: { track: async () => null, diff: async () => ({ files: [], additions: 0, deletions: 0, truncated: false }) },
    hooks: { ...huddleHooks, onEvent }
  } as unknown as RunDeps;
  const runs: RunCoordinator = new RunCoordinator(deps);
  if (setup !== 'solo') {
    const summaryOf = (id: string) => lastAnswer.get(id) ?? '';
    const emit = skipQuestions(() => service);
    service = new HuddleService({ ...evalHuddle, huddles, threads, artifacts, comments, runs, claims, hatOf, summaryOf, emit }, SETUP_OPTIONS[setup]);
  }

  return { meter, threads, artifacts, huddles, runs, service, runText, lastAnswer };
}

type World = ReturnType<typeof createWorld>;

/** Resolves once the huddle ended, nothing has run for a while, or the time is up. */
async function waitForEnd(
  { runs, huddles, service }: World,
  chat: { parentId: string; huddleId: string | undefined },
  limits: { startedAt: number; timeoutMs: number; idleMs: number }
): Promise<HuddleRun['ended']> {
  const { parentId, huddleId } = chat;
  // A member's status stays `running` until it calls huddle_done, so only a run in progress counts as work.
  const busy = () => runs.isBusy(parentId) || (huddleId ? huddles.members(huddleId).some((member) => runs.isBusy(member.threadId)) : false);
  let idleSince: number | null = null;
  for (;;) {
    if (service && huddleId && huddles.get(huddleId)?.status === 'ended') {
      return 'done';
    }

    if (busy()) {
      idleSince = null;
    } else {
      idleSince ??= Date.now();
      if (Date.now() - idleSince > limits.idleMs) {
        return service ? 'stalled' : 'done';
      }
    }

    if (Date.now() - limits.startedAt > limits.timeoutMs) {
      return 'timeout';
    }

    await sleep(200);
  }
}

/** The floor's posts, and each member's own, as names and text. */
function readFloor({ huddles }: World, huddleId: string | undefined): Pick<HuddleRun, 'floor' | 'members'> {
  const name = (actor: Actor): string => {
    if (actor === 'user' || actor === 'persona') {
      return actor === 'persona' ? 'Pengy' : 'user';
    }

    const member = huddles.member(agentIdOf(actor) ?? '');

    return member ? member.name : 'a member';
  };

  // The briefs the huddle sends its members are system text, not something anyone said: they stay out of the floor.
  const floorRows = huddleId ? huddles.floor(huddleId).filter((message) => !message.body.startsWith('[Huddle]')) : [];
  const members = huddleId ? huddles.members(huddleId) : [];

  return {
    floor: floorRows.map((message) => ({ name: name(message.from as Actor), body: message.body })),
    members: members.map((member) => ({
      name: member.name,
      posts: floorRows.filter((entry) => (entry.from as Actor) === agentActor(member.threadId)).map((entry) => entry.body)
    }))
  };
}

/** Runs one task in one setup, once. Never throws: a failure is a result with `ended: 'error'`. */
export async function runHuddle(task: HuddleTask, setup: Setup, options: HuddleRunOptions): Promise<HuddleRun> {
  const dir = mkdtempSync(join(tmpdir(), `pengy-huddle-${task.id}-`));
  const spill = mkdtempSync(join(tmpdir(), 'pengy-huddle-spill-'));
  const world = createWorld(setup, options, { dir, spill });
  const { meter, threads, artifacts, runs, service, runText, lastAnswer } = world;

  const parent = await threads.create(null, options.model, { title: task.id });
  const doc = await artifacts.create(parent.id, task.id, startingDocument(task));
  const timeoutMs = options.timeoutMs ?? 20 * 60_000;
  const idleMs = options.idleMs ?? 30_000;
  const t0 = Date.now();
  let ended: HuddleRun['ended'];
  let error: string | undefined;
  let huddleId: string | undefined;
  try {
    if (service) {
      huddleId = (
        await service.start(
          parent.id,
          task.request,
          hatsOf(task, PRESET_HATS).map((hat) => hat.id)
        )
      ).id;
    }

    runs.start(parent.id, task.request);
    ended = await waitForEnd(world, { parentId: parent.id, huddleId }, { startedAt: t0, timeoutMs, idleMs });
  } catch (e) {
    ended = 'error';
    error = String((e as Error)?.message ?? e).slice(0, 300);
  }

  const { floor, members } = readFloor(world, huddleId);
  const used = sumUsage(Object.values(meter.snapshot()));
  const result: HuddleRun = {
    task: task.id,
    model: options.model,
    setup,
    rep: options.rep ?? 0,
    ended,
    ...(error ? { error } : {}),
    seconds: Math.round((Date.now() - t0) / 100) / 10,
    document: (await artifacts.get(parent.id, doc.id))?.markdown ?? '',
    summary: lastAnswer.get(parent.id) ?? runText.get(parent.id) ?? '',
    floor,
    members,
    modelCalls: used.calls,
    inputTokens: used.input,
    outputTokens: used.output,
    at: new Date().toISOString()
  };
  if (huddleId) {
    service?.stopAll(huddleId);
  }

  rmSync(dir, { recursive: true, force: true });
  rmSync(spill, { recursive: true, force: true });

  return result;
}
