import type { Tab } from '@/tabs'
import { FilePreview } from '../FilePreview'
import { TraceView } from '../TraceView'
import { ArtifactEditor } from '../ArtifactEditor'
import { FlowEditor } from '../FlowEditor'
import { A2UIEditor } from '../A2UIEditor'
import { HtmlPreview } from '../HtmlPreview'
import { OfficeEditor } from '../OfficeEditor'
import { assertNever } from '../../../../shared/assert-never'
import { Browser } from './BrowserTab'
import { ChangesTab } from './ChangesTab'
import { FilesTab } from './FilesTab'
import { TurnDiffTab } from './TurnDiffTab'
import { JobsTab } from './JobsTab'
import { SideChatsList } from './SideChatsList'
import { SideChatPane } from './SideChatPane'
import { ArtifactsTab } from './ArtifactsTab'
import { ExpertTrace } from '../huddle/ExpertTrace'
import { memberNames } from '@/huddle-state'
import { ExpertsList } from '../huddle/ExpertsList'

/** What the pane shows for the active tab. */
interface TabBodyProps {
  tab: Tab
  threadId: string | null
  /** Whether the pane itself is open. */
  open: boolean
  dark: boolean
}

export function TabBody({ tab, threadId, open, dark }: TabBodyProps) {
  switch (tab.kind) {
    case 'doc':
      return <ArtifactEditor key={tab.id} dark={dark} docId={tab.id} />
    case 'flow':
      return <FlowEditor key={tab.id} dark={dark} docId={tab.id} />
    case 'a2ui':
      return <A2UIEditor key={tab.id} docId={tab.id} />
    case 'html':
      return <HtmlPreview key={tab.id} docId={tab.id} />
    case 'office':
      return <OfficeEditor key={tab.id} dark={dark} docId={tab.id} />
    case 'browser':
      return <Browser key={tab.id} tab={tab} live={open} />
    case 'trace':
      return <TraceView key={tab.id} callId={tab.id} />
    case 'moderator':
      return <ExpertTrace />
    case 'experts':
      return <ExpertsList />
    case 'sideChats':
      return threadId ? <SideChatsList parentId={threadId} /> : null
    case 'sideChat':
      if (!threadId) return null
      // An expert's work log is its trace; any other side chat is a conversation.
      return tab.id in memberNames.value ? <ExpertTrace key={tab.id} memberId={tab.id} /> : <SideChatPane key={tab.id} parentId={threadId} threadId={tab.id} />
    case 'file':
      return <FilePreview key={tab.id} path={tab.id} />
    case 'diff':
      return <TurnDiffTab key={tab.id} threadId={threadId} start={tab.start} end={tab.end} path={tab.path} dark={dark} />
    case 'files':
      return <FilesTab />
    case 'changes':
      return threadId ? <ChangesTab threadId={threadId} /> : null
    case 'artifacts':
      return threadId ? <ArtifactsTab threadId={threadId} /> : null
    case 'jobs':
      return <JobsTab />
    default:
      return assertNever(tab)
  }
}
