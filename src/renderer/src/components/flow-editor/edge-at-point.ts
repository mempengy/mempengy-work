/** The connection drawn under a point, away from its two ends, so a node dropped there splits it. */
export function findEdgeAtPoint(canvas: HTMLElement | null, clientX: number, clientY: number) {
  let closest: { id: string; distance: number } | null = null;
  const paths = canvas?.querySelectorAll<SVGPathElement>('.react-flow__edge-path') ?? [];
  for (const path of paths) {
    const edgeId = path.closest<SVGGElement>('.react-flow__edge')?.getAttribute('data-id');
    const matrix = path.getScreenCTM();
    if (!edgeId || !matrix) {
      continue;
    }

    const length = path.getTotalLength();
    if (length < 80) {
      continue;
    }

    for (let at = 32; at < length - 32; at += 8) {
      const point = path.getPointAtLength(at);
      const screenX = matrix.a * point.x + matrix.c * point.y + matrix.e;
      const screenY = matrix.b * point.x + matrix.d * point.y + matrix.f;
      const distance = Math.hypot(screenX - clientX, screenY - clientY);
      if (distance < 22 && (!closest || distance < closest.distance)) {
        closest = { id: edgeId, distance };
      }
    }
  }

  return closest?.id;
}
