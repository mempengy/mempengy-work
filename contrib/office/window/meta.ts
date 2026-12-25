import { FileSpreadsheet, FileText, Presentation } from 'lucide-preact';
import { copy } from '../../../src/feature-api/shared';
import { copy as officeCopy } from '../copy';

/** Word, Excel and PowerPoint files each get their own icon and name. */
export const officeMeta = (format?: string): { icon: typeof FileText; noun: string } => {
  if (format === 'pptx') {
    return { icon: Presentation, noun: copy.editor.kind.presentation };
  }

  return format === 'xlsx' ? { icon: FileSpreadsheet, noun: officeCopy.sheet.label } : { icon: FileText, noun: copy.editor.kind.document };
};
