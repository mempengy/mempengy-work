import { FRAME_SCHEME } from '@mempengy/shared/frame-scheme';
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

/** Who answers `com.mempengy.work.frame://` requests: one feature, given through `CoreAccess.frames` or `FeatureContext.frames`. */
export interface FrameServer {
  /** Answers every request on the scheme from now on. Real implementations return an unsubscribe handle that clears only this handler. */
  serve(respond: (url: string) => Response | Promise<Response>): (() => void) | void;
}

export interface HeadlessFrameServer extends FrameServer {
  /** Handles an HTTP `GET /frames/<host>/<path>` request by forwarding it to the registered frame handler. */
  handleRequest(pathname: string, search?: string): Promise<Response>;
}

const HEADLESS_FRAME_CSP =
  "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; media-src 'self' data: blob:; connect-src 'none'; form-action 'none'; base-uri 'none'";

/** Headless HTTP-backed FrameServer for `mempengy-server` (maps `/frames/<rest>` to `${FRAME_SCHEME}://<rest>`). */
export function createHeadlessFrameServer(): HeadlessFrameServer {
  let answer: ((url: string) => Response | Promise<Response>) | undefined;

  return {
    serve: (respond) => {
      answer = respond;

      return () => {
        if (answer === respond) {
          answer = undefined;
        }
      };
    },
    handleRequest: async (pathname, search = '') => {
      if (!answer) {
        return new Response('Not found', { status: 404 });
      }

      const rest = pathname.replace(/^\/frames\/?/, '');
      if (!rest) {
        return new Response('Not found', { status: 404 });
      }

      const upstream = await answer(`${FRAME_SCHEME}://${rest}${search}`);
      const headers = new Headers(upstream.headers);
      // Always replace the Electron scheme CSP with the HTTP `/frames/*` CSP so local frame assets load while staying offline.
      headers.set('content-security-policy', HEADLESS_FRAME_CSP);

      return new Response(upstream.body, { status: upstream.status, statusText: upstream.statusText, headers });
    }
  };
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

      return () => {
        if (answer === respond) {
          answer = undefined;
        }
      };
    }
  };
}
