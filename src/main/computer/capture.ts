/**
 * Lets the app's page stream one window: the one the agent is working in. The page cannot name a window, so it can only ever be
 * given that one. The stream stays in the page: it is not saved, and the model never gets it.
 */
import { session, type WebFrameMain } from 'electron';

export function serveWindowCapture(mainFrame: () => WebFrameMain | undefined, liveWindowId: () => number | undefined): void {
  session.defaultSession.setDisplayMediaRequestHandler((request, callback) => {
    const windowId = liveWindowId();
    if (windowId === undefined || !request.frame || request.frame !== mainFrame()) {
      return callback(null);
    }

    // On macOS the capturer's id for a window holds the same number the driver knows it by.
    callback({ video: { id: `window:${windowId}:0`, name: 'computer' } });
  });
}
