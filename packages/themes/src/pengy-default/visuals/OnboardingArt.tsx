import type { OnboardingStep } from '../../visuals';
import { PENGY_PATHS } from './Mark';

const stars = (points: [number, number][]) => (
  <path stroke-width="1.5" d={points.map(([left, top]) => `M${left} ${top - 3}v6M${left - 3} ${top}h6`).join('')} />
);

function Scene({ step }: { step: OnboardingStep }) {
  if (step === 'hello') {
    return (
      <>
        <path d="M28 162L66 104L82 118L108 72L134 114L146 106L182 162Z" fill="var(--card)" />
        <path d="M108 72L102 108L116 128M66 104L70 134" />
        <path d="M366 162L398 120L410 130L434 98L478 162Z" fill="var(--card)" />
        <path d="M434 98L430 130L442 144" />
        <path d="M12 162H190M206 162H212M330 162H508M40 176H92M112 176H124M396 180H452M468 180H476M150 188H170M340 188H362" />
        <path d="M192 164Q196 157 212 157H310Q326 157 330 164L320 176Q316 179 306 179H214Q204 179 201 175Z" fill="var(--card)" />
        <circle cx="462" cy="44" r="14" />
        <path d="M46 54H86M58 45Q68 34 78 45M186 34H214M356 68H386" />
        {stars([
          [224, 49],
          [330, 33],
          [490, 95],
          [24, 99]
        ])}
      </>
    );
  }

  if (step === 'model') {
    return (
      <>
        <path d="M444 30A22 22 0 1 0 466 62A18 18 0 0 1 444 30Z" fill="var(--card)" />
        <path d="M20 68C60 30 96 78 140 48S204 40 222 24M34 86C70 56 104 96 150 68S196 62 214 52" />
        {stars([
          [58, 28],
          [176, 88],
          [300, 30],
          [352, 58],
          [404, 100],
          [494, 88],
          [266, 20]
        ])}
        <circle cx="380" cy="26" r="1.5" />
        <circle cx="112" cy="24" r="1.5" />
        <circle cx="478" cy="124" r="1.5" />
        <path d="M12 162C70 140 118 150 164 162M344 162C392 132 444 134 508 162" />
        <path d="M372 162V142C372 120 418 120 418 142V162M388 162V150C388 141 402 141 402 150V162" fill="var(--card)" />
        <path d="M12 162H508M60 176H118M250 180H286M392 178H470" />
      </>
    );
  }

  return (
    <>
      <path d="M12 162H116L130 172L122 184M508 162H410L394 174L404 188M130 172L146 176M394 174L378 178" />
      <path
        d="M164 172L190 168L200 178L174 184ZM330 170L352 166L364 176L340 182ZM206 164L220 157H304L320 164L310 178H270L262 168L252 179H214Z"
        fill="var(--card)"
      />
      <path d="M72 162V92" />
      <path d="M72 94L112 104L72 116Z" fill="var(--card)" />
      <path d="M418 112C430 92 454 92 466 108L478 100L474 116L480 128L466 122C454 134 432 132 418 112Z" fill="var(--card)" />
      <circle cx="430" cy="110" r="1.5" />
      <path d="M426 146v8M444 144v12M462 146v8M150 56l8 8M178 34l4 10M356 40l-6 10M386 62l-10 6M128 100h12M372 96h10" />
      {stars([
        [34, 44],
        [110, 40],
        [330, 70],
        [488, 48],
        [240, 30]
      ])}
    </>
  );
}

/** The logo's penguin in this step's pose. Drawn on the mark's 32-unit grid with a lighter stroke. */
function Penguin({ step }: { step: OnboardingStep }) {
  const body = <path d={PENGY_PATHS.body} stroke-width="1.3" />;
  const beak = <path d={PENGY_PATHS.beak} fill="var(--primary)" stroke="none" />;
  const eye = <circle cx="19.2" cy={step === 'model' ? 8.9 : 9.3} r="1.2" fill="currentColor" stroke="none" />;
  const raised = <path d="M13.5 15.5C10 16 6 14.5 4.2 10.8" />;
  const ground = <path d={PENGY_PATHS.ground} />;
  if (step === 'hello') {
    return (
      <>
        {body}
        {beak}
        {eye}
        {raised}
        <path d="M2.6 8L1.2 6.6M4.8 7.2L4.6 5.2" stroke="var(--primary)" stroke-width="1" />
        {ground}
      </>
    );
  }

  if (step === 'model') {
    return (
      <>
        {body}
        {beak}
        {eye}
        <path d={PENGY_PATHS.wing} />
        <g fill="var(--primary)" stroke="none">
          <circle cx="26.4" cy="6.6" r=".65" />
          <circle cx="28.6" cy="4.2" r=".95" />
          <circle cx="31.4" cy="1.2" r="1.35" />
        </g>
        {ground}
      </>
    );
  }

  return (
    <>
      <g transform="translate(0 -2.6) rotate(-7 16 18)">
        {body}
        <path d="M9.5 26.2Q16 28 22.4 26.2" stroke-width="1.3" />
        {beak}
        <path d="M18 9.7Q19.2 8 20.4 9.7" stroke-width="1" />
        {raised}
      </g>
      {ground}
      <path d="M3.4 22L1.2 23M28.4 21L30.6 22M16 -.4V-2.2M8.6 2.6L7.4 1.2M25.4 2.6L26.6 1.2" stroke="var(--primary)" stroke-width="1" />
    </>
  );
}

export function OnboardingArt({ step, name }: { step: OnboardingStep; name: string }) {
  return (
    <svg
      viewBox="0 0 520 200"
      role="img"
      aria-label={`${name} the penguin`}
      fill="none"
      stroke-linecap="round"
      stroke-linejoin="round"
      class="block w-full shrink-0 border-b bg-sidebar text-foreground"
    >
      <g stroke="color-mix(in oklch, var(--muted-foreground) 45%, transparent)" stroke-width="2">
        <Scene step={step} />
      </g>
      <svg x="196" y="41" width="128" height="121" viewBox="-2 -4 36 34" stroke="currentColor" stroke-width="1.25" overflow="visible">
        <Penguin step={step} />
      </svg>
    </svg>
  );
}
