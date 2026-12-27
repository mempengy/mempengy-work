import type { AvatarLook } from '../../avatar-ids';
import { randomCostume, type Random } from './peek-costume';
import { loseTheHat } from './peek-lost-hat';
import {
  EASE_OUT,
  EYES_OUT,
  FALL,
  GO_UP,
  HAT_ONLY,
  HIDDEN,
  blink,
  face,
  hold,
  lift,
  moveTo,
  puppet,
  squash,
  turnAround,
  waddle,
  wave,
  type SceneMaker,
  type Step,
  type Tracks
} from './peek-motion';

/** What the easter egg can play. Every scene ends with the stage empty. */

const PERSONA: AvatarLook = { headwear: 'headset', outfit: 'none' };

/** Peeks over the line, looks around, hops up so its hat flies, waves and ducks. */
const peekAndHop: SceneMaker = (width, random) => {
  const scale = 3.5;
  const center = width / 2 / scale;

  return {
    ms: 4600,
    markup: puppet('a', randomCostume(random), scale),
    tracks: {
      'a.move': [
        [0, moveTo(center, HIDDEN), EASE_OUT],
        [480, moveTo(center, EYES_OUT)],
        [1750, moveTo(center, EYES_OUT)],
        [1930, moveTo(center, 15.6), GO_UP],
        [2190, moveTo(center, -4.5), FALL],
        [2420, moveTo(center)],
        [3990, moveTo(center), GO_UP],
        [4130, moveTo(center, -2.6), FALL],
        [4430, moveTo(center, HIDDEN)]
      ],
      'a.face': [[0, face(1)], ...turnAround(800, 1), ...turnAround(1430, -1)],
      'a.body': [
        [0, squash(1, 1)],
        [1750, squash(1, 1)],
        [1930, squash(1.07, 0.92)],
        [2070, squash(0.93, 1.09)],
        [2400, squash(1, 1)],
        [2480, squash(1.1, 0.88)],
        [2620, squash(0.97, 1.04)],
        [2760, squash(1, 1)],
        [2950, squash(1, 1, 5)],
        [3550, squash(1, 1, 5)],
        [3750, squash(1, 1)],
        [3990, squash(1.06, 0.93)],
        [4130, squash(0.95, 1.06)]
      ],
      'a.hat': [
        [0, lift(0)],
        [2190, lift(0), GO_UP],
        [2430, lift(-5), FALL],
        [2650, lift(0.5)],
        [2740, lift(-0.9)],
        [2840, lift(0)],
        [4130, lift(0), GO_UP],
        [4300, lift(-4)]
      ],
      'a.eye': blink(1130, 1690),
      ...wave('a', 2680)
    }
  };
};

/** Waddles in along the line, stops to wave and walks off. */
const strollBy: SceneMaker = (width, random) => {
  const scale = 3.1;
  const center = width / 2 / scale;
  const comeIn = waddle({ from: -20, to: center, start: 0, steps: 9 });
  const goOut = waddle({ from: center, to: width / scale + 18, start: 3600, steps: 9 });

  return {
    ms: 5500,
    markup: puppet('a', randomCostume(random), scale),
    tracks: {
      'a.move': [...comeIn.move, ...goOut.move],
      'a.body': [...comeIn.body, [1880, squash(1.05, 0.95)], [2020, squash(1, 1)], ...goOut.body],
      'a.hat': [
        [0, lift(0)],
        [1800, lift(0), GO_UP],
        [1930, lift(-2.2), FALL],
        [2060, lift(0)]
      ],
      'a.eye': blink(2150, 3420),
      ...wave('a', 2380)
    }
  };
};

/** The persona brings two experts, who hop in turn, wave and duck. */
const bringTheTeam: SceneMaker = (width, random) => {
  const small = 2.5;
  const large = 3.3;
  const spread = Math.min(72, width * 0.28);
  const appear = (name: string, left: number, side: number, [enter, hop, leave]: [number, number, number]): Tracks => ({
    [`${name}.move`]: [
      [0, moveTo(left, HIDDEN)],
      [enter, moveTo(left, HIDDEN), GO_UP],
      [enter + 260, moveTo(left, -3), FALL],
      [enter + 440, moveTo(left)],
      [hop, moveTo(left), GO_UP],
      [hop + 170, moveTo(left, -4.5), FALL],
      [hop + 340, moveTo(left)],
      [leave, moveTo(left), GO_UP],
      [leave + 120, moveTo(left, -2.4), FALL],
      [leave + 380, moveTo(left, HIDDEN)]
    ],
    [`${name}.body`]: [
      [0, squash(1, 1)],
      [enter + 430, squash(1, 1)],
      [enter + 510, squash(1.1, 0.89)],
      [enter + 660, squash(1, 1)],
      [hop - 90, squash(1.08, 0.92)],
      [hop + 80, squash(0.95, 1.07)],
      [hop + 330, squash(1, 1)],
      [hop + 410, squash(1.09, 0.9)],
      [hop + 560, squash(1, 1)]
    ],
    [`${name}.face`]: hold(face(side)),
    [`${name}.eye`]: blink(enter + 900)
  });
  const tossHat = (name: string, enter: number, hop: number): Tracks => ({
    [`${name}.hat`]: [
      [0, lift(0)],
      [enter + 260, lift(0), GO_UP],
      [enter + 460, lift(-3.6), FALL],
      [enter + 640, lift(0)],
      [hop + 170, lift(0), GO_UP],
      [hop + 370, lift(-4.4), FALL],
      [hop + 560, lift(0)]
    ]
  });

  return {
    ms: 4800,
    markup: puppet('b', randomCostume(random), small) + puppet('c', randomCostume(random), small) + puppet('a', PERSONA, large),
    tracks: {
      ...appear('a', width / 2 / large, 1, [0, 2250, 4300]),
      ...appear('b', (width / 2 - spread) / small, 1, [350, 2400, 4080]),
      ...appear('c', (width / 2 + spread) / small, -1, [620, 2550, 4180]),
      ...tossHat('b', 350, 2400),
      ...tossHat('c', 620, 2550),
      'a.face': [[0, face(1)], ...turnAround(1250, 1), ...turnAround(1800, -1)],
      ...wave('a', 2850),
      ...wave('b', 3000, 2),
      ...wave('c', 3100, 2)
    }
  };
};

/** A hat glides along the line by itself. Eyes come up under it, see you, and it bolts, only to pop out on the other side. */
const hatOnTheMove: SceneMaker = (width, random) => {
  const scale = 3.4;
  const near = (width * 0.2) / scale;
  const middle = (width * 0.52) / scale;
  const far = (width * 0.78) / scale;

  return {
    ms: 5900,
    markup: puppet('a', randomCostume(random), scale),
    tracks: {
      'a.move': [
        [0, moveTo(near, HIDDEN), EASE_OUT],
        [350, moveTo(near, HAT_ONLY)],
        [700, moveTo(near, HAT_ONLY)],
        [1150, moveTo((near + middle) / 2, HAT_ONLY)],
        [1350, moveTo((near + middle) / 2, HAT_ONLY)],
        [1800, moveTo(middle, HAT_ONLY)],
        [2050, moveTo(middle, HAT_ONLY), EASE_OUT],
        [2350, moveTo(middle, EYES_OUT)],
        [3150, moveTo(middle, EYES_OUT), FALL],
        [3270, moveTo(middle, HAT_ONLY), FALL],
        [3520, moveTo(far, HAT_ONLY)],
        [3660, moveTo(far, HIDDEN)],
        [4150, moveTo(near, HIDDEN), GO_UP],
        [4400, moveTo(near, -4), FALL],
        [4600, moveTo(near)],
        [5500, moveTo(near), GO_UP],
        [5600, moveTo(near, -2), FALL],
        [5860, moveTo(near, HIDDEN)]
      ],
      'a.face': [[0, face(1)], ...turnAround(2650, 1), ...turnAround(3130, -1)],
      'a.body': [
        [0, squash(1, 1)],
        [4580, squash(1, 1)],
        [4670, squash(1.1, 0.88)],
        [4820, squash(1, 1)]
      ],
      'a.hat': [
        [0, lift(0)],
        [3050, lift(0), GO_UP],
        [3180, lift(-3), FALL],
        [3290, lift(0)],
        [4400, lift(0), GO_UP],
        [4600, lift(-5), FALL],
        [4800, lift(0)]
      ],
      'a.eye': blink(2450, 2820, 3010),
      ...wave('a', 4760, 2)
    }
  };
};

/** Rare: a whole parade, and one who is late for it. */
const parade: SceneMaker = (width, random) => {
  const scale = 2.3;
  const names = ['a', 'b', 'c', 'd'];
  const gap = 26;
  const end = width / scale + 16;
  const beat = 190;
  const marchers = names.map((name, i): Tracks => {
    const walk = waddle({ from: -20, to: end, start: i * beat * 4, steps: Math.max(1, Math.round((end + 20) / (gap / 4))), beat });

    return {
      [`${name}.move`]: [[0, moveTo(-20)], ...walk.move],
      [`${name}.body`]: [[0, squash(1, 1)], ...walk.body],
      [`${name}.eye`]: blink(1500 + i * 700)
    };
  });
  const steps = Math.max(1, Math.round((end + 20) / (gap / 4)));
  const lastOut = (names.length - 1) * beat * 4 + steps * beat;
  const late = waddle({ from: -20, to: end, start: lastOut - 900, steps: Math.round(steps * 0.7), beat: 85 });
  const lateHat = late.move.filter((_, i) => i % 4 === 0).map(([time], i): Step => [time, lift(i % 2 ? -3 : 0)]);

  return {
    ms: Math.ceil(late.move.at(-1)![0]) + 100,
    markup: [...names, 'late'].map((name) => puppet(name, randomCostume(random), scale)).join(''),
    tracks: {
      ...Object.assign({}, ...marchers),
      'late.move': [[0, moveTo(-20)], ...late.move],
      'late.body': [[0, squash(1, 1)], ...late.body],
      'late.hat': [[0, lift(0)], ...lateHat]
    }
  };
};

export const SCENES: Record<string, SceneMaker> = { peekAndHop, strollBy, bringTheTeam, loseTheHat, hatOnTheMove, parade };

const RARE_SCENE = 'parade';
const RARE_CHANCE = 0.12;
const EVERYDAY_SCENES = Object.keys(SCENES).filter((name) => name !== RARE_SCENE);

/** Deals the scenes like cards: each one plays before any comes back, never the same twice in a row, and now and then the rare one. */
export function sceneDealer(random: Random = Math.random): () => string {
  let deck: string[] = [];
  let previous = '';

  return () => {
    if (previous && previous !== RARE_SCENE && random() < RARE_CHANCE) {
      previous = RARE_SCENE;

      return previous;
    }

    if (deck.length === 0) {
      deck = EVERYDAY_SCENES.map((name) => ({ name, order: random() }))
        .sort((first, second) => first.order - second.order)
        .map(({ name }) => name);
      if (deck[0] === previous) {
        deck.push(deck.shift()!);
      }
    }

    previous = deck.shift()!;

    return previous;
  };
}
