/** Excel and PowerPoint files: the agent's tools for making and changing them, and their link to the editor open beside the chat. */
import { defineContract, type ContribTool, type FeatureManifest } from '../../feature-api/contract';
import type { OfficeLiveRequest } from './common/live';
import { OFFICE_GUIDE } from './common/guide';

/** The file is read again whenever the user may have changed it. */
const reading: ContribTool = { effect: 'internal', category: 'artifact', limits: { repeat: 'guard', rereadable: true } };
const changing: ContribTool = { effect: 'internal', category: 'artifact', limits: { repeat: 'guard', changes: true } };
/** The same, on a file that is already there. */
const editing: ContribTool = { ...changing, editsArtifact: true };

export interface OfficeApi {
  /** The open editor's answer to an `office.live` request. */
  reply(rid: number, value: unknown): void;
}

export interface OfficeEvents {
  /** The agent's tools ask the open Office editor, which answers with `reply`. */
  live: OfficeLiveRequest;
}

export const officeContract = defineContract<OfficeApi, OfficeEvents>('office', {
  placement: {
    reply: 'container'
  }
});

export const office: FeatureManifest = {
  id: 'office',
  ipc: officeContract,
  // It reads and writes the chats' documents, and signs and guards its writes like the other agents'.
  capabilities: ['core-stores'],
  tools: {
    office_create: changing,
    office_find: reading,
    office_outline: reading,
    office_preview: { effect: 'internal', category: 'artifact', limits: { repeat: 'guard' } },
    office_read: reading,
    office_replace: editing,
    office_pptx_edit: editing,
    office_pptx_replace_slide: editing,
    office_xlsx_write: editing
  },
  toolGroups: {
    office: {
      summary: 'Excel and PowerPoint files the user can edit beside the chat',
      tools: [
        'office_create',
        'office_find',
        'office_outline',
        'office_preview',
        'office_read',
        'office_replace',
        'office_pptx_edit',
        'office_pptx_replace_slide',
        'office_xlsx_write'
      ],
      guide: OFFICE_GUIDE
    }
  }
};
