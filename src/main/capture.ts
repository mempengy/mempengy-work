/** Lets the app's page stream what the agent works in. The stream stays in the page: it is not saved, and the model never gets it. */
import type { WebFrameMain } from 'electron';
import { CaptureChoice, type Working } from './capture-choice';
import { requireDesktop } from './ipc/electron-ui';

export function serveCapture(mainFrame: () => WebFrameMain | undefined, working: Working<WebFrameMain>): CaptureChoice<WebFrameMain> {
  const { session } = requireDesktop('Screen capture');
  const choice = new CaptureChoice(working);
  session.defaultSession.setDisplayMediaRequestHandler((request, callback) => {
    const video = request.frame && request.frame === mainFrame() ? choice.take() : null;
    callback(video ? { video } : null);
  });

  return choice;
}
