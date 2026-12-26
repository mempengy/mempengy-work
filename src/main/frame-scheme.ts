import { FRAME_SCHEME } from '../shared/frame-scheme';
import { FILE_SCHEME } from './file-scheme';
import { requireDesktop } from './ipc/electron-ui';

const ofFrame = (url: string | undefined) => !!url && url.startsWith(`${FRAME_SCHEME}:`);

/** Must run before the app is ready, and Electron takes only one such call: the browser's file scheme is here too. */
export function registerFrameScheme() {
  const { protocol } = requireDesktop('Frame scheme');
  protocol.registerSchemesAsPrivileged([
    { scheme: FRAME_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } },
    { scheme: FILE_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } }
  ]);
}

/** Who answers `com.mempengy.work.frame://` requests: one feature, given through `CoreAccess.frames`. */
export interface FrameServer {
  /** Answers every request on the scheme from now on. A later call replaces the one before. */
  serve(respond: (url: string) => Response | Promise<Response>): void;
}

/**
 * The app's sandboxed page scheme. Its frames are kept off the network and away from the camera, microphone and the like, whoever
 * serves the files. WebRTC gets past both; that gap is known (docs/show-tools-plan.md).
 */
export function serveFrames(): FrameServer {
  const { session } = requireDesktop('Frame server');
  let answer: ((url: string) => Response | Promise<Response>) | undefined;
  const defaultSession = session.defaultSession;
  defaultSession.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*', 'file://*/*'] }, (details, callback) => {
    let fromFrame = false;
    try {
      for (let frame = details.frame; frame; frame = frame.parent) {
        fromFrame ||= ofFrame(frame.url);
      }
    } catch {
      // The frame is already gone. Its CSP applied while it lived.
    }

    callback({ cancel: fromFrame });
  });
  defaultSession.setPermissionRequestHandler((_wc, _permission, callback, details) => callback(!ofFrame(details.requestingUrl)));
  defaultSession.protocol.handle(FRAME_SCHEME, (request) => answer?.(request.url) ?? new Response('Not found', { status: 404 }));

  return {
    serve: (respond) => {
      answer = respond;
    }
  };
}
