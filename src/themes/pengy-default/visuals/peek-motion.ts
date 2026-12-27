import type { AvatarLook } from '../../avatar-ids';
import { BODY, EYEWEAR, HEADWEAR, OUTFITS, PROPS, WING, dot, line, partOf, shape } from './avatar-parts';
import type { Random } from './peek-costume';

/**
 * The puppet the easter egg moves, and the moves its scenes are made of. A track is a list of steps for one part of a puppet, named
 * `<puppet>.<part>`. A part can also have a `<puppet>.<part>#` track, which shows and hides it. Distances are in the units the
 * penguin is drawn in, with its feet on the footer line at 0 and up as negative.
 */

export type Step = [ms: number, frame: Keyframe, easing?: string];
export type Tracks = Record<string, Step[]>;

export interface Scene {
  ms: number;
  markup: string;
  tracks: Tracks;
}
/** Makes a scene for a stage this many pixels wide. */
export type SceneMaker = (width: number, random: Random) => Scene;

/** The middle of the body and its feet, in the grid the parts are drawn on. */
const CENTER_X = 16.2;
const FEET_Y = 26.2;

export const EASE_OUT = 'cubic-bezier(.22,1,.36,1)';
/** Leaving the ground and coming back to it. */
export const GO_UP = 'cubic-bezier(0,.55,.45,1)';
export const FALL = 'cubic-bezier(.55,0,1,.45)';
const CUT = 'steps(1, end)';

export const HIDDEN = 32;
/** Only the hat shows, then the hat and the eyes. */
export const HAT_ONLY = 18.3;
export const EYES_OUT = 13.6;

export const moveTo = (left: number, top = 0): Keyframe => ({ transform: `translate(${left}px, ${top}px)` });
export const lift = (top: number) => moveTo(0, top);
export const rotate = (degrees: number): Keyframe => ({ transform: `rotate(${degrees}deg)` });
export const squash = (wide: number, tall: number, tilt = 0): Keyframe => ({ transform: `rotate(${tilt}deg) scale(${wide}, ${tall})` });
export const show = (opacity: number): Keyframe => ({ opacity });
export const face = (side: number): Keyframe => ({ transform: `scaleX(${side})` });
const openEye = (open: number): Keyframe => ({ transform: `scaleY(${open})` });

/** Holds one pose for the whole scene. */
export const hold = (frame: Keyframe): Step[] => [
  [0, frame],
  [1, frame]
];

const layer = (name: string, pivot: string, content: string, opacity = 1) =>
  `<g data-part="${name}" style="transform-origin:${pivot}" opacity="${opacity}">${content}</g>`;

/** A penguin in layers, so its hat, eye and wing move by themselves. */
export function puppet(name: string, look: AvatarLook, scale: number): string {
  const wing = layer(`${name}.rest`, '0 0', line(WING));
  const raisedWing = layer(`${name}.wave`, '13.5px 14.8px', shape('M13.5 14.2C10.8 16.8 11 21.6 14.6 24C16.8 21 16.6 16.8 13.5 14.2Z'), 0);
  const eye = layer(`${name}.eye`, '19.2px 9.3px', dot(19.2, 9.3, 1.25)) + layer(`${name}.happy`, '0 0', line('M17.5 9.9Q19.2 7.5 20.9 9.9'), 0);
  const beak = '<path fill="var(--primary)" stroke="none" d="M22.5 8.8L27.4 10.2L22.5 11.7Z"/>';
  const hat = layer(`${name}.hat`, '17px 7px', partOf(HEADWEAR, look.headwear));
  const prop = `<g transform="translate(2.2 -.9)">${partOf(PROPS, look.prop ?? 'none')}</g>`;
  const body = [shape(BODY), line('M8.8 26.2H23.2'), partOf(OUTFITS, look.outfit), wing, beak, eye, partOf(EYEWEAR, look.eyewear ?? 'none'), hat, prop];

  return stand(name, scale, layer(`${name}.body`, `${CENTER_X}px ${FEET_Y}px`, [...body, raisedWing].join('')));
}

/** A hat on its own, for when its owner has lost it. It moves as if it were still worn by a penguin at the same place. */
export const looseHat = (name: string, headwear: string, scale: number): string =>
  stand(name, scale, layer(`${name}.body`, '17px 5px', partOf(HEADWEAR, headwear)));

const stand = (name: string, scale: number, content: string): string =>
  `<g transform="scale(${scale}) translate(${-CENTER_X} ${-FEET_Y})">${layer(`${name}.move`, '0 0', layer(`${name}.face`, `${CENTER_X}px 0`, content))}</g>`;

/** A quick turn of the head to the other side. It is cut at the middle, so the penguin is never seen edge-on. */
export const turnAround = (start: number, from: number): Step[] => [
  [start, face(from)],
  [start + 60, face(from * 0.45), CUT],
  [start + 75, face(from * -0.45)],
  [start + 135, face(-from)]
];

export const blink = (...times: number[]): Step[] => [
  [0, openEye(1)],
  ...times.flatMap((time): Step[] => [
    [time, openEye(1)],
    [time + 70, openEye(0.1)],
    [time + 150, openEye(1)]
  ])
];

/** The wing goes up, swings, and comes back to the side, with a smile all the while. */
export function wave(name: string, start: number, swings = 3): Tracks {
  const raised = start + 200;
  const flaps = Array.from({ length: swings }, (_, i): Step[] => [
    [raised + i * 330, rotate(120)],
    [raised + i * 330 + 165, rotate(82)]
  ]);
  const end = raised + swings * 330;
  const swap = (before: number, during: number): Step[] => [
    [0, show(before), CUT],
    [start, show(during), CUT],
    [end, show(before)]
  ];

  return {
    [`${name}.wave`]: [[0, rotate(0)], [start, rotate(0), EASE_OUT], ...flaps.flat(), [end, rotate(0)]],
    [`${name}.wave#`]: swap(0, 1),
    [`${name}.happy#`]: swap(0, 1),
    [`${name}.rest#`]: swap(1, 0),
    [`${name}.eye#`]: swap(1, 0)
  };
}

interface Walk {
  from: number;
  to: number;
  start: number;
  steps: number;
  /** How long one step takes. */
  beat?: number;
}

/** Waddles from one place to another, rocking from foot to foot. */
export function waddle({ from, to, start, steps, beat = 200 }: Walk): { move: Step[]; body: Step[] } {
  const stride = (to - from) / steps;
  const move: Step[] = [];
  const body: Step[] = [];
  for (let i = 0; i <= steps; i++) {
    const time = start + i * beat;
    const left = from + stride * i;
    const isStanding = i === 0 || i === steps;
    move.push([time, moveTo(left), GO_UP]);
    body.push([time, squash(1.02, 0.98, isStanding ? 0 : 7 * (i % 2 ? 1 : -1))]);
    if (i < steps) {
      move.push([time + beat / 2, moveTo(left + stride / 2, -1.5), FALL]);
    }
  }

  return { move, body };
}
