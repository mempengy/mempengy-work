import { randomCostume } from './peek-costume';
import {
  EASE_OUT,
  FALL,
  GO_UP,
  blink,
  face,
  looseHat,
  moveTo,
  puppet,
  rotate,
  show,
  squash,
  waddle,
  type SceneMaker,
  type Step,
  type Tracks
} from './peek-motion';

/** When the hat lands back on its owner's head. */
const caught = 4540;

/** The hat by itself: it tumbles to the line, lies there, and is flipped back up. */
function hatTracks(center: number, slipAt: number): Tracks {
  const hatDrop = 18.5;

  return {
    'hat.move': [
      [0, moveTo(center, 13.3)],
      [slipAt, moveTo(center, 13.3), GO_UP],
      [slipAt + 180, moveTo(center, 4), FALL],
      [slipAt + 420, moveTo(center, hatDrop), GO_UP],
      [slipAt + 510, moveTo(center, hatDrop - 2), FALL],
      [slipAt + 600, moveTo(center, hatDrop)],
      [4120, moveTo(center, hatDrop), GO_UP],
      [4360, moveTo(center, -8), FALL],
      [caught, moveTo(center)]
    ],
    'hat.face': [
      [0, face(1), 'steps(1, end)'],
      [4360, face(-1)]
    ],
    'hat.body': [
      [0, rotate(90)],
      [slipAt, rotate(90)],
      [slipAt + 420, rotate(360)],
      [4120, rotate(360)],
      [caught, rotate(720)]
    ],
    'hat.move#': [
      [0, show(0), 'steps(1, end)'],
      [slipAt, show(1), 'steps(1, end)'],
      [caught, show(0)]
    ]
  };
}

/** Shoots by on its belly and loses its hat. It comes back for it, flips it onto its head, and leaves with dignity. */
export const loseTheHat: SceneMaker = (width, random) => {
  const scale = 3;
  const center = width / 2 / scale;
  const start = -34;
  const end = width / scale + 12;
  const slideMs = 900;
  // Lying down, the head is this far ahead of the feet. The hat slips off when the head is just past the middle.
  const reach = 20.4;
  const bellyHeight = -8.7;
  const slipAt = Math.round(((center - reach - start) / (end - start)) * slideMs);
  const back = waddle({ from: width / scale + 20, to: center, start: 2500, steps: 7 });
  const leave = waddle({ from: center, to: -20, start: 5250, steps: 8, beat: 180 });
  const costume = randomCostume(random);

  return {
    ms: 6800,
    markup: puppet('a', { ...costume, prop: 'none' }, scale) + looseHat('hat', costume.headwear, scale),
    tracks: {
      'a.move': [
        [0, moveTo(start, bellyHeight), 'linear'],
        [slideMs, moveTo(end, bellyHeight)],
        // Its head comes back round the edge to look for the hat.
        [slideMs + 1, moveTo(width / scale + 20)],
        [1700, moveTo(width / scale + 20), EASE_OUT],
        [1950, moveTo(width / scale + 4)],
        [2350, moveTo(width / scale + 4)],
        [2499, moveTo(width / scale + 20)],
        ...back.move
          .filter(([time]) => time >= 2700)
          .concat([
            [caught, moveTo(center)],
            [caught + 80, moveTo(center, 1)],
            [caught + 200, moveTo(center)]
          ] as Step[]),
        ...leave.move
      ],
      'a.face': [
        [0, face(1), 'steps(1, end)'],
        [slideMs + 1, face(-1)]
      ],
      'a.body': [
        [0, rotate(90), 'steps(1, end)'],
        [slideMs + 1, squash(1, 1)],
        ...back.body,
        [4050, squash(1.05, 0.94)],
        [4200, squash(0.97, 1.05)],
        [caught, squash(1, 1)],
        [caught + 80, squash(1.09, 0.9)],
        [caught + 250, squash(1, 1)],
        ...leave.body
      ],
      'a.hat#': [
        [0, show(1), 'steps(1, end)'],
        [slipAt, show(0), 'steps(1, end)'],
        [caught, show(1)]
      ],
      'a.eye': blink(2100, 2280, 3980),
      'a.happy#': [
        [0, show(0), 'steps(1, end)'],
        [caught + 100, show(1), 'steps(1, end)'],
        [5250, show(0)]
      ],
      'a.eye#': [
        [0, show(1), 'steps(1, end)'],
        [caught + 100, show(0), 'steps(1, end)'],
        [5250, show(1)]
      ],
      ...hatTracks(center, slipAt)
    }
  };
};
