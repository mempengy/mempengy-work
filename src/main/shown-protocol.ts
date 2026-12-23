import { protocol, session } from 'electron';
import { FRAME_SCHEME } from '../shared/shown';
import { FILE_SCHEME } from './browser/file-scheme';
import type { ShownStore } from './shown';

const ofFrame = (url: string | undefined) => !!url && url.startsWith(`${FRAME_SCHEME}:`);

/** Must run before the app is ready, and Electron takes only one such call: the browser's file scheme is here too. */
export function registerFrameScheme() {
  protocol.registerSchemesAsPrivileged([
    { scheme: FRAME_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } },
    { scheme: FILE_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } }
  ]);
}

/** Serves shown files, and keeps their frames off the network and away from the camera, microphone and the like. */
export function serveFrames(store: ShownStore) {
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
  defaultSession.protocol.handle(FRAME_SCHEME, (request) => store.respond(request.url));
}
