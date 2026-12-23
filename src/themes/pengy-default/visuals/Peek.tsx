import { useEffect, useRef } from 'preact/hooks';
import { randomCostume } from './peek-costume';
import { puppet, type Scene, type Step } from './peek-motion';
import { SCENES, sceneDealer } from './peek-scenes';

// Easter egg: penguins turn up on the sidebar footer line. The scene, the costumes and the side they come from change every time.

const HEIGHT = 140;
/** The footer line, just above the bottom edge of the stage. */
const FLOOR = HEIGHT - 0.5;

/** Kept while the app runs, so closing and playing again does not repeat a scene. */
const nextScene = sceneDealer();

function draw(stage: SVGSVGElement, width: number, markup: string, isMirrored: boolean) {
  const place = isMirrored ? `translate(${width} ${FLOOR}) scale(-1 1)` : `translate(0 ${FLOOR})`;
  stage.innerHTML = `<g transform="${place}">${markup}</g>`;
}

function animate(part: Element, steps: Step[], ms: number): Animation {
  const frames = steps.map(([time, frame, easing = 'ease-in-out']) => ({ ...frame, offset: time / ms, easing }));
  // Hold the last pose until the end.
  const last = frames[frames.length - 1];
  if (last.offset < 1) {
    frames.push({ ...last, offset: 1 });
  }

  return part.animate(frames, { duration: ms, fill: 'both' });
}

function play(stage: SVGSVGElement, { ms, tracks }: Scene): Animation[] {
  // A little faster or slower each time.
  const playbackRate = 0.94 + Math.random() * 0.16;

  return Object.entries(tracks).map(([name, steps]) => {
    const animation = animate(stage.querySelector(`[data-part="${name.replace('#', '')}"]`)!, steps, ms);
    animation.playbackRate = playbackRate;

    return animation;
  });
}

/** No movement: fade a still penguin in and out. */
function fadeStill(stage: SVGSVGElement): Animation[] {
  const frames = [{ opacity: 0 }, { opacity: 1 }, { opacity: 1 }, { opacity: 0 }];

  return [stage.animate(frames, { duration: 2400, fill: 'both' })];
}

/** Plays once on mount, then calls `onDone`. */
export function Peek({ onDone }: { onDone: () => void }) {
  const root = useRef<SVGSVGElement>(null);

  useEffect(() => {
    const stage = root.current!;
    const width = stage.clientWidth;
    const isMirrored = Math.random() < 0.5;
    let animations: Animation[];
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) {
      draw(stage, width, `<g transform="translate(${width / 2} 0)">${puppet('a', randomCostume(Math.random), 3.5)}</g>`, isMirrored);
      animations = fadeStill(stage);
    } else {
      const scene = SCENES[nextScene()](width, Math.random);
      draw(stage, width, scene.markup, isMirrored);
      animations = play(stage, scene);
    }

    animations[0].onfinish = onDone;

    return () => animations.forEach((animation) => animation.cancel());
    // oxlint-disable-next-line react/exhaustive-deps -- once on mount: a new `onDone` from the parent must not replay it
  }, []);

  return (
    <svg
      ref={root}
      height={HEIGHT}
      aria-hidden
      class="pointer-events-none absolute bottom-full left-0 z-10 w-full overflow-hidden"
      fill="var(--sidebar)"
      stroke="var(--foreground)"
      stroke-width="1.35"
      stroke-linecap="round"
      stroke-linejoin="round"
    />
  );
}
