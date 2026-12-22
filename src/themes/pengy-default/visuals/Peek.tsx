import { useEffect, useRef } from 'preact/hooks';

// Easter egg: a penguin peeks over the sidebar footer line, waves, and ducks back.

const DURATION = 4200;
const HIDDEN_Y = 134;
const PEEK_Y = 57;
const UP_Y = 14;

type Step = [ms: number, frame: Keyframe, easing?: string];

const shiftDown = (px: number) => ({ transform: `translateY(${px}px)` });
const scale = (sx: number, sy: number) => ({ transform: `scale(${sx}, ${sy})` });
const rotate = (deg: number) => ({ transform: `rotate(${deg}deg)` });
const look = (px: number, open = 1) => ({ transform: `translateX(${px}px) scaleY(${open})` });
const show = (opacity: number) => ({ opacity });

const RISE: Step[] = [
  [0, shiftDown(HIDDEN_Y), 'cubic-bezier(.22,1,.36,1)'],
  [450, shiftDown(PEEK_Y)],
  [1300, shiftDown(PEEK_Y)],
  [1450, shiftDown(PEEK_Y + 11), 'cubic-bezier(.34,1.56,.64,1)'],
  [1900, shiftDown(UP_Y)],
  [3500, shiftDown(UP_Y), 'ease-out'],
  [3720, shiftDown(UP_Y - 7), 'cubic-bezier(.55,0,1,.45)'],
  [4100, shiftDown(HIDDEN_Y)]
];

const SQUASH: Step[] = [
  [0, scale(1, 1)],
  [1450, scale(1.06, 0.93)],
  [1650, scale(0.95, 1.06)],
  [1880, scale(1.05, 0.96)],
  [2060, scale(0.99, 1.01)],
  [2200, scale(1, 1)],
  [3500, scale(1, 1)],
  [3650, scale(1.05, 0.95)],
  [3800, scale(0.96, 1.05)]
];

const WAVE: Step[] = [
  [0, rotate(0)],
  [1900, rotate(0)],
  [2150, rotate(-115)],
  [2350, rotate(-92)],
  [2550, rotate(-130)],
  [2750, rotate(-92)],
  [2950, rotate(-130)],
  [3150, rotate(-105)],
  [3450, rotate(0)]
];

const GLANCE: Step[] = [
  [0, look(0)],
  [600, look(0)],
  [700, look(-3)],
  [900, look(-3)],
  [1000, look(3)],
  [1180, look(3)],
  [1260, look(0)],
  [1310, look(0, 0.1)],
  [1370, look(0)]
];

// Open eyes swap for closed, happy ones while waving.
const EYES_OPEN: Step[] = [
  [0, show(1)],
  [2100, show(1), 'steps(1, end)'],
  [2101, show(0)],
  [3200, show(0), 'steps(1, end)'],
  [3201, show(1)]
];

const EYES_HAPPY: Step[] = [
  [0, show(0)],
  [2100, show(0), 'steps(1, end)'],
  [2101, show(1)],
  [3200, show(1), 'steps(1, end)'],
  [3201, show(0)]
];

function animate(el: Element, steps: Step[]): Animation {
  const frames = steps.map(([ms, frame, easing = 'ease-in-out']) => ({ ...frame, offset: ms / DURATION, easing }));
  // Hold the last pose until the end.
  const last = frames[frames.length - 1];
  if (last.offset < 1) {
    frames.push({ ...last, offset: 1 });
  }

  return el.animate(frames, { duration: DURATION, fill: 'both' });
}

/** No movement: fade a still penguin in and out. Returns what cancels it. */
function fadeStill(svg: SVGSVGElement, penguin: SVGElement, onDone: () => void) {
  penguin.style.transform = `translateY(${UP_Y}px)`;
  const fade = svg.animate([show(0), show(1), show(1), show(0)], { duration: 2400, fill: 'both' });
  fade.onfinish = onDone;

  return () => fade.cancel();
}

/** Plays once on mount, then calls `onDone`. */
export function Peek({ onDone }: { onDone: () => void }) {
  const root = useRef<SVGSVGElement>(null);

  useEffect(() => {
    const svg = root.current!;
    const part = (name: string) => svg.querySelector(`[data-part="${name}"]`)!;

    if (matchMedia('(prefers-reduced-motion: reduce)').matches) {
      return fadeStill(svg, part('penguin') as SVGElement, onDone);
    }

    const rise = animate(part('penguin'), RISE);
    const others = [
      animate(part('body'), SQUASH),
      animate(part('wing'), WAVE),
      animate(part('eyes'), GLANCE),
      animate(part('eyes'), EYES_OPEN),
      animate(part('happy'), EYES_HAPPY)
    ];
    rise.onfinish = onDone;

    return () => [rise, ...others].forEach((animation) => animation.cancel());
    // oxlint-disable-next-line react/exhaustive-deps -- once on mount: a new `onDone` from the parent must not replay it
  }, []);

  return (
    <svg
      ref={root}
      width={154}
      height={173}
      viewBox="0 -24 128 144"
      aria-hidden
      class="pointer-events-none absolute bottom-[calc(100%+1px)] left-10 z-10 overflow-hidden text-foreground"
    >
      <g data-part="penguin" style={{ transform: `translateY(${HIDDEN_Y}px)` }}>
        <g
          data-part="body"
          class="origin-[64px_120px]"
          stroke="currentColor"
          stroke-width="2.8"
          stroke-linecap="round"
          stroke-linejoin="round"
          fill="var(--sidebar)"
        >
          <path d="M29 77C17 84 10 99 15 109C23 108 29 99 33 89" />
          <path d="M64 25C87 25 98 41 100 59C102 76 111 89 110 106C108 128 89 136 64 136C39 136 20 128 18 106C17 89 26 76 28 59C30 41 41 25 64 25Z" />
          <path d="M62 25C60 19 64 16 69 17" fill="none" stroke-width="2.4" />
          <path
            d="M36 133C27 116 29 92 39 78C34 71 33 62 35 53C37 43 44 39 51 39C57 39 62 42 64 46C66 42 71 39 77 39C84 39 91 43 93 53C95 62 94 71 89 78C99 92 101 116 92 133"
            fill="none"
            stroke-width="1.8"
          />
          <g stroke="none" fill="#f59aa6" opacity="0.7">
            <ellipse cx="42" cy="68" rx="6" ry="3.6" />
            <ellipse cx="86" cy="68" rx="6" ry="3.6" />
          </g>
          <g data-part="eyes" class="origin-[64px_56px]" stroke="none">
            <g fill="currentColor">
              <circle cx="49" cy="56" r="5.5" />
              <circle cx="79" cy="56" r="5.5" />
            </g>
            <g fill="var(--sidebar)">
              <circle cx="51" cy="53.8" r="2" />
              <circle cx="81" cy="53.8" r="2" />
            </g>
          </g>
          <path data-part="happy" d="M43 58Q49 49 55 58M73 58Q79 49 85 58" fill="none" opacity="0" />
          <path d="M53 66C57 61 71 61 75 66C72 72 68 75 64 75C60 75 56 72 53 66Z" fill="var(--primary)" stroke="var(--primary)" stroke-width="2" />
          <g data-part="wing" class="origin-[99px_80px]">
            <path d="M99 77C111 84 118 99 113 109C105 108 99 99 95 89" />
          </g>
        </g>
      </g>
    </svg>
  );
}
