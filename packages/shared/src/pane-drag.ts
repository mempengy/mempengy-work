/** Pure helpers for dragging conversations across panes and Electron windows. */

export const PANE_DRAG_MIME = 'application/x-pengy-thread';

export type PaneDropPosition = 'left' | 'right' | 'top' | 'bottom' | 'center' | 'within';

export interface PaneDragPayload {
  threadId: string | null;
  sourceWindowId: number;
  sourcePaneId: string | null;
  sourceType: 'sidebar' | 'pane';
  isCopy?: boolean;
  /** What the dragged pane kept (its tabs, history and the like), for the pane it becomes. Opaque here. */
  paneState?: unknown;
}

export interface ScreenPoint {
  x: number;
  y: number;
}

export interface ScreenRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface WindowSize {
  width: number;
  height: number;
}

export type DropAction = 'noop' | 'replace' | 'split';

/** Serializes a pane drag payload for HTML5 DataTransfer. */
export function serializePaneDrag(payload: PaneDragPayload): string {
  return JSON.stringify(payload);
}

/** Parses a pane drag payload from raw JSON text, returning null if malformed. */
export function parsePaneDrag(raw: string | null | undefined): PaneDragPayload | null {
  if (!raw) {
    return null;
  }

  try {
    const parsed = JSON.parse(raw) as Partial<PaneDragPayload>;
    if (parsed.sourceType !== 'sidebar' && parsed.sourceType !== 'pane') {
      return null;
    }

    if (typeof parsed.sourceWindowId !== 'number' || !Number.isFinite(parsed.sourceWindowId)) {
      return null;
    }

    if (parsed.threadId !== null && typeof parsed.threadId !== 'string') {
      return null;
    }

    if (parsed.sourcePaneId !== null && typeof parsed.sourcePaneId !== 'string') {
      return null;
    }

    return {
      threadId: parsed.threadId,
      sourceWindowId: parsed.sourceWindowId,
      sourcePaneId: parsed.sourcePaneId,
      sourceType: parsed.sourceType,
      isCopy: Boolean(parsed.isCopy),
      ...(parsed.paneState && typeof parsed.paneState === 'object' ? { paneState: parsed.paneState } : {})
    };
  } catch {
    return null;
  }
}

/** True when a native DragEvent or PointerEvent carries a Pengy conversation payload. */
export function isPaneDragEvent(event: DragEvent | PointerEvent | undefined | null): boolean {
  if (!event || !('dataTransfer' in event)) {
    return false;
  }

  const types = event.dataTransfer?.types;
  if (!types) {
    return false;
  }

  return Array.from(types).includes(PANE_DRAG_MIME);
}

/** Some native drags end without screen coordinates. Let Electron sample the cursor in that case. */
export function getDragEndPoint({ screenX, screenY }: Pick<DragEvent, 'screenX' | 'screenY'>): ScreenPoint | undefined {
  if (!Number.isFinite(screenX) || !Number.isFinite(screenY) || (screenX === 0 && screenY === 0)) {
    return undefined;
  }

  return { x: screenX, y: screenY };
}

/** True when a point falls inside a rectangle (inclusive of edges). */
export function isPointInsideRect(point: ScreenPoint, rect: ScreenRect): boolean {
  return point.x >= rect.x && point.x <= rect.x + rect.width && point.y >= rect.y && point.y <= rect.y + rect.height;
}

/** True when a point is outside every rectangle in the list. */
export function isPointOutsideAllRects(point: ScreenPoint, rects: ScreenRect[]): boolean {
  for (const rect of rects) {
    if (isPointInsideRect(point, rect)) {
      return false;
    }
  }

  return true;
}

/** Computes a torn-out window's bounds centered on the cursor and clamped inside the display work area. */
export function computeTearOutBounds(cursor: ScreenPoint, workArea: ScreenRect, preferred?: Partial<WindowSize>): ScreenRect {
  const width = Math.min(workArea.width, Math.max(520, Math.round(preferred?.width ?? workArea.width * 0.72)));
  const height = Math.min(workArea.height, Math.max(480, Math.round(preferred?.height ?? workArea.height * 0.8)));
  const maxX = workArea.x + workArea.width - width;
  const maxY = workArea.y + workArea.height - height;
  const x = Math.min(maxX, Math.max(workArea.x, Math.round(cursor.x - width / 2)));
  const y = Math.min(maxY, Math.max(workArea.y, Math.round(cursor.y - 24)));

  return { x, y, width, height };
}

/** Normalizes a Dockview drop position to either a split direction or a center replace. */
export function toSplitDirection(position: PaneDropPosition): 'left' | 'right' | 'above' | 'below' | null {
  if (position === 'left') {
    return 'left';
  }

  if (position === 'right') {
    return 'right';
  }

  if (position === 'top') {
    return 'above';
  }

  if (position === 'bottom') {
    return 'below';
  }

  return null;
}

/** Decides whether dropping a conversation onto a target pane should do nothing, replace, or split. */
export function resolveDropAction(payload: PaneDragPayload, targetWindowId: number, targetPaneId: string, position: PaneDropPosition): DropAction {
  const isSamePane = payload.sourceType === 'pane' && payload.sourceWindowId === targetWindowId && payload.sourcePaneId === targetPaneId;
  if (isSamePane) {
    return 'noop';
  }

  if (toSplitDirection(position) !== null) {
    return 'split';
  }

  return 'replace';
}

/** True when a dragged pane's source panel should be removed after a successful drop. */
export function shouldCloseSourcePane(payload: PaneDragPayload, isCopy: boolean): boolean {
  return payload.sourceType === 'pane' && payload.sourcePaneId !== null && !isCopy;
}
