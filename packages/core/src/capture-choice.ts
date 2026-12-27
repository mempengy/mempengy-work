/**
 * Which stream the page may have. It says what it is about to ask for, and gets it only while the agent works there, once for each
 * time it says. No Electron here, so it can be tested.
 */
import type { CaptureSource } from '@mempengy/shared/capture';

export interface Working<Frame> {
  windowId: () => number | undefined;
  /** The page of a tab the agent is working in, and of no other. */
  tabFrame: (tabId: string) => Frame | undefined;
}

export class CaptureChoice<Frame> {
  private chosen: CaptureSource | null = null;

  constructor(private working: Working<Frame>) {}

  choose(source: CaptureSource): void {
    this.chosen = source;
  }

  /** What to hand the capturer, or null to refuse. */
  take(): { id: string; name: string } | Frame | null {
    const source = this.chosen;
    this.chosen = null;
    if (source?.kind === 'window') {
      // On macOS the capturer's id for a window holds the same number the driver knows it by.
      return source.windowId === this.working.windowId() ? { id: `window:${source.windowId}:0`, name: 'window' } : null;
    }

    return source ? (this.working.tabFrame(source.tabId) ?? null) : null;
  }
}
