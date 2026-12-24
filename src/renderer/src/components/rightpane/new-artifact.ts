import type { FileText } from 'lucide-preact';
import { FilePlus, FileSpreadsheet, Presentation } from 'lucide-preact';
import { api } from '@/api';
import { docsOf, markSeen } from '@/docs';
import { setPane } from '@/layout';
import { titleToFocus } from '../editor-state';
import { openTab } from '@/tabs';
import type { NewArtifact } from '../../../../shared/ipc';
import { copy } from '../../../../themes/active';

/** What the user can start from the pane, in menu order. */
export const NEW_ITEMS: { what: NewArtifact; label: string; icon: typeof FileText }[] = [
  { what: 'doc', label: copy.editor.kind.document, icon: FilePlus },
  { what: 'xlsx', label: copy.pane.newArtifact.spreadsheet, icon: FileSpreadsheet },
  { what: 'pptx', label: copy.pane.newArtifact.presentation, icon: Presentation }
];

/**
 * Starts an empty file in this chat and opens it. The agent finds it in artifact_list like any other, so the two can work on it together.
 * Our own create is marked as seen, so it is not mistaken for an agent change.
 */
export async function createArtifact(threadId: string, what: NewArtifact) {
  const made = await api.artifacts.new(threadId, what);
  markSeen(threadId, [made, ...docsOf(threadId).filter((doc) => doc.id !== made.id)]);
  if (made.kind === 'doc') {
    titleToFocus.value = made.id;
  }

  openTab(threadId, { kind: made.kind, id: made.id });
  setPane(threadId, true);
}
