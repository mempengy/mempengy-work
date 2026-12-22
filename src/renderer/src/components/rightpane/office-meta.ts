import { FileSpreadsheet, FileText, Presentation } from 'lucide-preact'
import type { OfficeFormat } from '../../../../shared/ipc'

/** Word, Excel and PowerPoint files each get their own icon and name. */
export const officeMeta = (format?: OfficeFormat): { icon: typeof FileText; noun: string } =>
  format === 'pptx' ? { icon: Presentation, noun: 'Presentation' } : format === 'xlsx' ? { icon: FileSpreadsheet, noun: 'Spreadsheet' } : { icon: FileText, noun: 'Document' }
