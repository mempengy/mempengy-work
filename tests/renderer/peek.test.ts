import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SCENES, sceneDealer } from '../../src/themes/pengy-default/visuals/peek-scenes';
import { randomCostume } from '../../src/themes/pengy-default/visuals/peek-costume';
import { HEADWEAR } from '../../src/themes/pengy-default/visuals/avatar-parts';

/** Numbers that look random and are the same on every run. */
function seeded(seed = 7) {
  let state = seed;

  return () => {
    state = (state * 16807) % 2147483647;

    return state / 2147483647;
  };
}

test('every scene moves parts that are drawn, in time order, at any sidebar width', () => {
  for (const [name, make] of Object.entries(SCENES)) {
    for (const width of [180, 256, 420]) {
      const scene = make(width, seeded());
      for (const [track, steps] of Object.entries(scene.tracks)) {
        assert.ok(scene.markup.includes(`data-part="${track.replace('#', '')}"`), `${name} ${track}`);
        const times = steps.map(([time]) => time);
        assert.deepEqual(
          times,
          [...times].sort((first, second) => first - second),
          `${name} ${track} at ${width}`
        );
        assert.ok(times[0] === 0 && times.at(-1)! <= scene.ms, `${name} ${track} at ${width}`);
      }

      assert.ok(!scene.markup.includes('undefined') && !scene.markup.includes('NaN'));
    }
  }
});

test('the dealer plays every scene and never the same one twice in a row', () => {
  const next = sceneDealer(seeded());
  const played = Array.from({ length: 200 }, next);
  assert.deepEqual([...new Set(played)].sort(), Object.keys(SCENES).sort());
  assert.ok(played.every((name, i) => name !== played[i - 1]));
  assert.ok(played.filter((name) => name === 'parade').length < 50);
});

test('costumes vary, and each has a hat that can fly', () => {
  const random = seeded();
  const costumes = Array.from({ length: 200 }, () => randomCostume(random));
  assert.ok(costumes.every((look) => look.headwear in HEADWEAR && !['none', 'headset', 'glasses'].includes(look.headwear)));
  assert.ok(new Set(costumes.map((look) => JSON.stringify(look))).size > 80);
});
