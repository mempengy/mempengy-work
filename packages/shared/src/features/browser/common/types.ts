export interface BrowserTabInfo {
  id: string;
  threadId: string;
  url: string;
  title: string;
  loading: boolean;
  canBack: boolean;
  canForward: boolean;
  busy: boolean;
  controlled: boolean;
}

export interface BrowserFrameEvent {
  tabId: string;
  dataUrl: string;
  width: number;
  height: number;
}

export type BrowserInputEvent =
  | { kind: 'mouse'; type: 'mousePressed' | 'mouseReleased' | 'mouseMoved'; x: number; y: number; button?: 'left' | 'right' | 'middle'; clickCount?: number }
  | { kind: 'wheel'; x: number; y: number; deltaX: number; deltaY: number }
  | { kind: 'key'; type: 'keyDown' | 'keyUp' | 'char'; key: string; text?: string };

/**
 * Pushed from main: a tab appeared (the agent may have opened it), changed, or was closed by the agent. `working` and `idle` say
 * which tab a chat's agent is working in.
 */
export type BrowserEvent = (
  { type: 'opened'; byAgent: boolean } | { type: 'state' } | { type: 'closed' } | { type: 'show' } | { type: 'hide' } | { type: 'working' } | { type: 'idle' }
) &
  BrowserTabInfo;
