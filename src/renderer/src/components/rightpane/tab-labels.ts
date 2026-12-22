import { FileDiff, GitCompareArrows, FileSpreadsheet, FileText, Files, Globe, LayoutGrid, Monitor, Presentation, Users, MessageSquare, ScrollText, ListTodo, Workflow } from 'lucide-preact'
import type { OfficeFormat } from '../../../../shared/ipc'
import { activeId, personaName } from '@/state'
import { stateOf } from '@/agent'
import { memberNames } from '@/huddle-state'
import { docList } from '@/docs'
import { browserInfo, browserLabel } from '@/browser'
import type { Tab } from '@/tabs'
import { findTask } from '../../../../shared/transcript'
import { assertNever } from '../../../../shared/assert-never'

/** Word, Excel and PowerPoint files each get their own icon and name. */
export const officeMeta = (format?: OfficeFormat): { icon: typeof FileText; noun: string } =>
  format === 'pptx' ? { icon: Presentation, noun: 'Presentation' } : format === 'xlsx' ? { icon: FileSpreadsheet, noun: 'Spreadsheet' } : { icon: FileText, noun: 'Document' }

export const tabMeta = (t: Tab): { icon: typeof FileText; fallback: string } => {
  switch (t.kind) {
    case 'trace':
      return { icon: Users, fallback: 'Subagent' }
    case 'moderator':
      return { icon: ScrollText, fallback: 'Moderator' }
    case 'experts':
      return { icon: Users, fallback: 'Experts' }
    case 'sideChats':
      return { icon: MessageSquare, fallback: 'Side chats' }
    case 'sideChat':
      // An expert's work log is the same kind of tab as the moderator's.
      return memberNames.value[t.id] ? { icon: ScrollText, fallback: 'Work log' } : { icon: MessageSquare, fallback: 'Side chat' }
    case 'flow':
      return { icon: Workflow, fallback: 'Flow' }
    case 'a2ui':
      return { icon: LayoutGrid, fallback: 'Visual' }
    case 'html':
      return { icon: Monitor, fallback: 'Canvas' }
    case 'office': {
      const m = officeMeta(docList.value.find((d) => d.id === t.id)?.format)
      return { icon: m.icon, fallback: m.noun }
    }
    case 'diff':
      return { icon: FileDiff, fallback: 'Changes' }
    case 'doc':
    case 'file':
      return { icon: FileText, fallback: 'Document' }
    case 'browser':
      return { icon: Globe, fallback: 'Browser' }
    case 'jobs':
      return { icon: ListTodo, fallback: 'Background tasks' }
    case 'files':
      return { icon: Files, fallback: 'Files' }
    case 'changes':
      return { icon: GitCompareArrows, fallback: 'Changes' }
    case 'artifacts':
      return { icon: LayoutGrid, fallback: 'Artifacts' }
    default:
      return assertNever(t)
  }
}

/** A sub-agent's tab is named after the task it was given. */
const traceLabel = (callId: string): string => {
  const d = String(findTask(stateOf(activeId.value), callId)?.args.description ?? '').replace(/\s+/g, ' ').trim()
  return d ? `Subagent: ${d.length > 28 ? d.slice(0, 27) + '…' : d}` : 'Subagent'
}

export const labelOf = (t: Tab): string => {
  switch (t.kind) {
    case 'trace':
      return traceLabel(t.id)
    case 'moderator':
      return `${personaName()} · Work log`
    case 'experts':
      return 'Experts'
    case 'sideChats':
      return 'Side chats'
    case 'sideChat':
      return t.title ?? 'Side chat'
    case 'doc':
    case 'flow':
    case 'a2ui':
    case 'html':
    case 'office':
      return docList.value.find((d) => d.id === t.id)?.title ?? tabMeta(t).fallback
    case 'file':
      return t.id.split('/').pop() ?? t.id
    case 'diff':
      return t.path.split('/').pop() ?? t.path
    case 'browser': {
      const live = browserInfo.value[t.id]
      return browserLabel({ ...t, ...(live ? { title: live.title || t.title, url: live.url || t.url } : {}) })
    }
    case 'jobs':
      return 'Background tasks'
    case 'files':
      return 'Files'
    case 'changes':
      return 'Changes'
    case 'artifacts':
      return 'Artifacts'
    default:
      return assertNever(t)
  }
}
