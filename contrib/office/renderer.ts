import { answerOfficeRequest } from '../../src/renderer/src/components/editor-state';
import { contribClient, onContribEvent } from '../../src/renderer/src/contrib-host/client';
import type { RendererFeature } from '../../src/renderer/src/contrib-host/types';
import { office, officeContract } from './shared';

/** Answers the agent's tools for the open editor. Registered at start-up, so a request is always answered (with nothing when no editor is open). */
function answerLiveRequests() {
  const main = contribClient(officeContract);
  onContribEvent(officeContract, 'live', async (request) => {
    const value = await answerOfficeRequest(request).catch((e) => void console.error('Live edit failed', e));
    void main.reply(request.rid, value ?? null);
  });
}

export const officeRenderer: RendererFeature = {
  manifest: office,
  start: answerLiveRequests,
  preview: { reply: () => undefined }
};
