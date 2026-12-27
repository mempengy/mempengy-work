export type Bounds = { x: number; y: number; width: number; height: number };

/** A DOMRect as whole pixels, the shape the main process positions a native view with. */
export const roundedBounds = (rect: Bounds): Bounds => ({
  x: Math.round(rect.x),
  y: Math.round(rect.y),
  width: Math.round(rect.width),
  height: Math.round(rect.height)
});

export const sameBounds = (left: Bounds | null, right: Bounds | null): boolean =>
  left === right || (!!left && !!right && left.x === right.x && left.y === right.y && left.width === right.width && left.height === right.height);
