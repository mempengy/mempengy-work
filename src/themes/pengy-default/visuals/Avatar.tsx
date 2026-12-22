import { penguinSvg } from './avatar-parts';

/** A member drawn as a penguin dressed for its expert. Plain SVG built from the fixed parts, so the markup is trusted. */
export function Avatar({ color, headwear, outfit, size = 28 }: { color: string; headwear: string; outfit: string; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 64 64"
      class="shrink-0"
      role="img"
      aria-hidden="true"
      dangerouslySetInnerHTML={{ __html: penguinSvg(color, headwear, outfit) }}
    />
  );
}
