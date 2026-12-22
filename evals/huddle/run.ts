/**
 * Runs one huddle task on the real agent (AgentService, RunCoordinator, HuddleService, the artifact and huddle tools) in a fresh
 * in-memory database, with the task's starting document as the chat's document. The model is the only thing swapped in.
 * Setups: `solo` is an ordinary chat with the request; `hub` is a huddle where members speak only through the facilitator;
 * `threads` is the default huddle, where members talk to each other directly.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { BaseLanguageModel } from '@langchain/core/language_models/base';
import { AgentService } from '../../src/main/agent/service';
import { artifactTools } from '../../src/main/agent/tools/artifact-tools';
import { askTools } from '../../src/main/agent/tools/ask-tools';
import { huddleTools } from '../../src/main/huddle/tools';
import { toolGroupTools } from '../../src/main/agent/tool-groups';
import { contextLimit } from '../../src/main/agent/context';
import { modelInfo, profileFor } from '../../src/main/agent/profiles';
import { ThreadStore } from '../../src/main/db';
import { ArtifactStore } from '../../src/main/artifacts';
import { ClaimStore } from '../../src/main/claims';
import { CommentStore } from '../../src/main/comments';
import { HuddleService, type HuddleOptions } from '../../src/main/huddle/service';
import { HuddleStore } from '../../src/main/huddle/store';
import { RunCoordinator, type RunDeps } from '../../src/main/runs';
import { SessionStore } from '../../src/main/sessions';
import { memberActor, memberIdOf, type Actor } from '../../src/shared/actor';
import { PRESET_HATS, THREAD_MESSAGE_LIMIT, type Hat } from '../../src/shared/huddle/hats';
import type { AgentEvent } from '../../src/shared/events';
import type { AppModels } from '../code/models';
import { Meter } from '../code/run';
import { hatsOf, startingDocument, type HuddleTask } from './tasks';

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

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Runs one task in one setup, once. Never throws: a failure is a result with `ended: 'error'`. */
export async function runHuddle(task: HuddleTask, setup: Setup, o: HuddleRunOptions): Promise<HuddleRun> {
  const dir = mkdtempSync(join(tmpdir(), `pengy-huddle-${task.id}-`));
  const spill = mkdtempSync(join(tmpdir(), 'pengy-huddle-spill-'));
  const meter = new Meter();
  const threads = new ThreadStore(':memory:');
  const artifacts = new ArtifactStore(threads.db);
  const comments = new CommentStore(threads.db);
  const huddles = new HuddleStore(threads.db);
  const claims = new ClaimStore(threads.db, (a) => {
    const m = huddles.member(memberIdOf(a) ?? '');

    return m ? m.name : 'a member';
  });
  const sessions = new SessionStore(threads);
  const windowOf = (id: string) => o.facts?.contextLimit(id) ?? contextLimit(id);
  const profile = profileFor(modelInfo(o.model, windowOf(o.model)));
  // The last answer of each chat's latest run: the summary of a huddle is the facilitator's last answer.
  const runText = new Map<string, string>();
  const lastAnswer = new Map<string, string>();
  const actorOf = (id: string): Actor => (huddles.member(id) ? memberActor(id) : 'persona');
  const hatOf = (id: string): Hat | undefined => PRESET_HATS.find((h) => h.id === id);

  let service: HuddleService | undefined;
  let runs!: RunCoordinator;
  const agent = new AgentService({
    profileFor: () => profile,
    ...(o.facts ? { seesImages: o.facts.seesImages, takesImagesInToolResults: o.facts.takesImagesInToolResults } : {}),
    resolveModel: o.resolveModel,
    callbacks: [meter],
    tools: () => [
      ...artifactTools(artifacts, comments, (id) => threads.resourceThreadId(id), actorOf, {
        store: claims,
        huddleOn: (id) => !!huddles.active(id),
        changed: (id) => {
          const h = huddles.active(id);
          if (h) {
            service?.publish(h.id);
          }
        }
      }),
      ...(service ? huddleTools(service) : []),
      ...askTools(),
      ...toolGroupTools()
    ],
    contextLimit: (id) => windowOf(id),
    spillDir: spill
  });

  const onEvent = (id: string, ev: AgentEvent) => {
    if (ev.type === 'run_start') {
      runText.set(id, '');
    } else if (ev.type === 'token' && !ev.ns.length) {
      runText.set(id, (runText.get(id) ?? '') + ev.text);
    } else if (ev.type === 'run_end') {
      lastAnswer.set(id, runText.get(id) ?? '');
    }
    // The eval has no one to ask: it approves what the agent asks to do, and skips questions.
    else if (ev.type === 'interrupt') {
      setImmediate(() =>
        runs.resume(
          id,
          ev.requests.map(() => ({ type: 'approve' as const }))
        )
      );
    } else if (ev.type === 'ask') {
      setImmediate(() => runs.answer(id, ev.callId, null));
    }

    service?.onEvent(id, ev);
  };

  const deps: RunDeps = {
    settings: { activeModel: o.model, helperFor: () => '', permissionMode: 'auto', sandbox: { enabled: true, network: false } },
    threads,
    sessions,
    agent,
    attachments: { resolve: (a: unknown) => a, content: async (t: string) => t },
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
    huddles,
    hatOf,
    huddleInbox: (id: string) => service?.inboxFor(id) ?? [],
    huddleSettings: () => ({ blindRound: service?.blindRound() ?? true }),
    onEvent
  } as unknown as RunDeps;
  runs = new RunCoordinator(deps);
  if (setup !== 'solo') {
    service = new HuddleService(
      { huddles, threads, artifacts, comments, runs, claims, hatOf, usage: () => 0, personaName: () => 'Pengy', summaryOf: (id) => lastAnswer.get(id) ?? '' },
      SETUP_OPTIONS[setup]
    );
  }

  const parent = threads.create(null, o.model, task.id);
  const doc = artifacts.create(parent.id, task.id, startingDocument(task));
  const timeoutMs = o.timeoutMs ?? 20 * 60_000;
  const idleMs = o.idleMs ?? 30_000;
  const t0 = Date.now();
  let ended: HuddleRun['ended'] = 'done';
  let error: string | undefined;
  let huddleId: string | undefined;
  // A member's status stays `running` until it calls huddle_done, so only a run in progress counts as work.
  const busy = () => runs.isBusy(parent.id) || (huddleId ? huddles.members(huddleId).some((m) => runs.isBusy(m.threadId)) : false);
  try {
    if (service) {
      huddleId = service.start(
        parent.id,
        task.request,
        hatsOf(task, PRESET_HATS).map((h) => h.id)
      ).id;
    }

    runs.start(parent.id, task.request);
    let idleSince: number | null = null;
    for (;;) {
      if (service && huddleId && huddles.get(huddleId)?.status === 'ended') {
        break;
      }

      if (busy()) {
        idleSince = null;
      } else {
        idleSince ??= Date.now();
        if (Date.now() - idleSince > idleMs) {
          ended = service ? 'stalled' : 'done';
          break;
        }
      }

      if (Date.now() - t0 > timeoutMs) {
        ended = 'timeout';
        break;
      }

      await sleep(200);
    }
  } catch (e) {
    ended = 'error';
    error = String((e as Error)?.message ?? e).slice(0, 300);
  }

  const name = (a: Actor): string => {
    if (a === 'user' || a === 'persona') {
      return a === 'persona' ? 'Pengy' : 'user';
    }

    const m = huddles.member(memberIdOf(a) ?? '');

    return m ? m.name : 'a member';
  };

  // The briefs the huddle sends its members are system text, not something anyone said: they stay out of the floor.
  const floorRows = huddleId ? huddles.floor(huddleId).filter((m) => !m.body.startsWith('[Huddle]')) : [];
  const members = huddleId ? huddles.members(huddleId) : [];
  const result: HuddleRun = {
    task: task.id,
    model: o.model,
    setup,
    rep: o.rep ?? 0,
    ended,
    ...(error ? { error } : {}),
    seconds: Math.round((Date.now() - t0) / 100) / 10,
    document: artifacts.get(parent.id, doc.id)?.markdown ?? '',
    summary: lastAnswer.get(parent.id) ?? runText.get(parent.id) ?? '',
    floor: floorRows.map((m) => ({ name: name(m.from as Actor), body: m.body })),
    members: members.map((m) => ({ name: m.name, posts: floorRows.filter((x) => (x.from as Actor) === memberActor(m.threadId)).map((x) => x.body) })),
    modelCalls: meter.calls,
    inputTokens: meter.input,
    outputTokens: meter.output,
    at: new Date().toISOString()
  };
  if (huddleId) {
    service?.stopAll(huddleId);
  }

  rmSync(dir, { recursive: true, force: true });
  rmSync(spill, { recursive: true, force: true });

  return result;
}
