import type { AgentEvent } from '../../../../src/shared/events';
import type { RendererFeature } from '../../../../src/renderer/src/contrib-host/types';
import { toFeatureEvent, type HuddleEvent } from '../../common/events';
import { playHatch } from './hatch';
import { playHuddle } from './huddle';
import { playHuddleBudget, playHuddleQuestions } from './questions';

type Play = (threadId: string, message: string) => [number, AgentEvent | HuddleEvent][];

/** A demo that plays the huddle's events as the huddle sends them, in the shape the window gets them. */
const asDemo =
  (play: Play) =>
  (threadId: string, message: string): [number, AgentEvent][] =>
    play(threadId, message).map(([pause, event]): [number, AgentEvent] => [
      pause,
      event.type.startsWith('huddle_') ? toFeatureEvent(event as HuddleEvent) : (event as AgentEvent)
    ]);

/** The messages that play a huddle in the preview. */
export const huddleDemos: NonNullable<RendererFeature['demos']> = [
  [/\bhatch demo\b/i, asDemo(playHatch)],
  [/\bbudget demo\b/i, asDemo(playHuddleBudget)],
  [/\bquestion card demo\b/i, asDemo(playHuddleQuestions)],
  [/\bhuddle demo\b/i, asDemo(playHuddle)]
];
