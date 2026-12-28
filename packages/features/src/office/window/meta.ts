import { File, FileSpreadsheet, FileText, Presentation } from 'lucide-preact';
import { copy } from '@mempengy/shared/feature-api/shared';
import { copy as officeCopy } from '@mempengy/shared/features/office/copy';

/** Word, Excel and PowerPoint files each get their own icon and name. */
export const officeMeta = (format?: string): { icon: typeof FileText; noun: string } => {
  if (format === 'pptx') {
    return { icon: Presentation, noun: officeCopy.presentationNoun };
  }

  if (format === 'xlsx') {
    return { icon: FileSpreadsheet, noun: officeCopy.sheet.label };
  }

  // Any other format is a file the agent kept from a computer, not a document.
  return format && format !== 'docx' ? { icon: File, noun: format.toUpperCase() } : { icon: FileText, noun: copy.editor.kind.document };
};
