import type { AvatarLook } from '../../avatar-ids';
import { penguinSvg } from './avatar-parts';

/** A member drawn as a penguin dressed for its expert, on a disc of its color. Plain SVG built from fixed parts, so the markup is trusted. */
export function Avatar({ color, look, size = 28 }: { color: string; look: AvatarLook; size?: number }) {
  const { viewBox, markup } = penguinSvg(color, look, size);

  return (
    <svg
      width={size}
      height={size}
      viewBox={viewBox}
      className="shrink-0 overflow-hidden rounded-full"
      style={{ background: `color-mix(in srgb, ${color} var(--avatar-tint), var(--background))` }}
      role="img"
      aria-hidden="true"
      dangerouslySetInnerHTML={{ __html: markup }}
    />
  );
}
