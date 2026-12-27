import { FileSpreadsheet, FileText, Presentation } from 'lucide-preact';
import { copy } from '@mempengy/shared/feature-api/shared';
import { copy as officeCopy } from '@mempengy/shared/features/office/copy';

/** Word, Excel and PowerPoint files each get their own icon and name. */
export const officeMeta = (format?: string): { icon: typeof FileText; noun: string } => {
  if (format === 'pptx') {
    return { icon: Presentation, noun: officeCopy.presentationNoun };
  }

  return format === 'xlsx' ? { icon: FileSpreadsheet, noun: officeCopy.sheet.label } : { icon: FileText, noun: copy.editor.kind.document };
};
