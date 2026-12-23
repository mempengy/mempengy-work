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

/**
 * Pushed from main: a tab appeared (the agent may have opened it), changed, or was closed by the agent. `working` and `idle` say
 * which tab a chat's agent is working in.
 */
export type BrowserEvent = (
  { type: 'opened'; byAgent: boolean } | { type: 'state' } | { type: 'closed' } | { type: 'show' } | { type: 'hide' } | { type: 'working' } | { type: 'idle' }
) &
  BrowserTabInfo;
