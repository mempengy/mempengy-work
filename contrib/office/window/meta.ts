import { FileSpreadsheet, FileText, Presentation } from 'lucide-preact';
import type { OfficeFormat } from '../../../src/shared/ipc';
import { copy } from '../../../src/themes/active';

/** Word, Excel and PowerPoint files each get their own icon and name. */
export const officeMeta = (format?: OfficeFormat): { icon: typeof FileText; noun: string } => {
  if (format === 'pptx') {
    return { icon: Presentation, noun: copy.editor.kind.presentation };
  }

  return format === 'xlsx' ? { icon: FileSpreadsheet, noun: copy.editor.sheet.label } : { icon: FileText, noun: copy.editor.kind.document };
};
