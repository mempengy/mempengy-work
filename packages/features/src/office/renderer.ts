import { FileSpreadsheet, Presentation } from 'lucide-preact';
import { contribClient, onContribEvent, type RendererFeature } from '@mempengy/feature-api/renderer';
import { copy } from '@mempengy/shared/features/office/copy';
import { office, officeContract } from '@mempengy/shared/features/office/shared';
import { OfficeActions } from './window/OfficeActions';
import { officeMeta } from './window/meta';
import { answerOfficeRequest } from './window/answerers';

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
  fakeFile: async (path) => {
    const { fakeDeck } = await import('./dev/fake-deck');

    return fakeDeck(path);
  },
  artifactTypes: {
    file: {
      icon: (format) => officeMeta(format).icon,
      noun: (format) => officeMeta(format).noun,
      load: () => import('./window/OfficeEditor').then((module) => ({ default: module.OfficeEditor })),
      toolPrefix: 'office_',
      newEntries: [
        { what: 'xlsx', label: copy.newSpreadsheet, icon: FileSpreadsheet },
        { what: 'pptx', label: copy.newPresentation, icon: Presentation }
      ],
      Actions: OfficeActions
    }
  },
  claimParts: {
    slide: { label: copy.claims.slide, count: copy.claims.slidesCount },
    range: { label: (name) => name, count: copy.claims.rangesCount }
  },
  toolWords: {
    office_create: [copy.office_create.done, copy.office_create.doing, (arg) => (arg('title') ? `“${arg('title')}”` : copy.office_create.unnamed)],
    office_outline: [copy.office_outline.done, copy.office_outline.doing],
    office_read: [copy.office_read.done, copy.office_read.doing],
    office_find: [copy.office_find.done, copy.office_find.doing],
    office_preview: [copy.office_preview.done, copy.office_preview.doing],
    office_replace: [copy.office_replace.done, copy.office_replace.doing],
    office_pptx_edit: [copy.office_pptx_edit.done, copy.office_pptx_edit.doing],
    office_pptx_replace_slide: [copy.office_pptx_replace_slide.done, copy.office_pptx_replace_slide.doing],
    office_xlsx_write: [copy.office_xlsx_write.done, copy.office_xlsx_write.doing]
  },
  preview: { reply: () => undefined }
};
