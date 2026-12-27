/** What the page asks to stream: the window the agent works in, or one of its browser tabs. */
export type CaptureSource = { kind: 'window'; windowId: number } | { kind: 'tab'; tabId: string };
