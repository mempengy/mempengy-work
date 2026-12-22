import { protocol, session } from 'electron';
import { FRAME_SCHEME } from '../shared/shown';
import type { ShownStore } from './shown';

const ofFrame = (url: string | undefined) => !!url && url.startsWith(`${FRAME_SCHEME}:`);

/** Must run before the app is ready. */
export function registerFrameScheme() {
  protocol.registerSchemesAsPrivileged([
    { scheme: FRAME_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } }
  ]);
}

/** Serves shown files, and keeps their frames off the network and away from the camera, microphone and the like. */
export function serveFrames(store: ShownStore) {
  const s = session.defaultSession;
  s.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*', 'file://*/*'] }, (details, callback) => {
    let fromFrame = false;
    try {
      for (let f = details.frame; f; f = f.parent) {
        fromFrame ||= ofFrame(f.url);
      }
    } catch {
      // The frame is already gone. Its CSP applied while it lived.
    }

    callback({ cancel: fromFrame });
  });
  s.setPermissionRequestHandler((_wc, _permission, callback, details) => callback(!ofFrame(details.requestingUrl)));
  s.protocol.handle(FRAME_SCHEME, (request) => store.respond(request.url));
}
