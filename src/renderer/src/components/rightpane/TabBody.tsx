import type { Tab } from '@/tabs'
import { keyOf } from '@/tabs'
import { FilePreview } from '../FilePreview'
import { ArtifactEditor } from '../ArtifactEditor'
import { FlowEditor } from '../FlowEditor'
import { A2UIEditor } from '../A2UIEditor'
import { HtmlPreview } from '../HtmlPreview'
import { OfficeEditor } from '../OfficeEditor'
import { Browser } from './BrowserTab'
import { ChangesTab } from './ChangesTab'
import { FilesTab } from './FilesTab'
import { TurnDiffTab } from './TurnDiffTab'
import { JobsTab } from './JobsTab'
import { ArtifactsTab } from './ArtifactsTab'
import { huddleTabBodies } from '@/huddle/tab-bodies'
import { sideChatTabBodies } from '@/side-chats/tab-bodies'
import { subagentTabBodies } from '@/subagents/tab-bodies'
import type { BodyProps, TabBodyDef, TabBodyMap, TabBodySlice } from './tab-def'

type Core = 'doc' | 'flow' | 'a2ui' | 'html' | 'office' | 'browser' | 'artifacts' | 'files' | 'changes' | 'jobs' | 'file' | 'diff'

/** The tabs the pane itself provides. */
const coreTabBodies: TabBodySlice<Core> = {
  doc: ({ tab, dark }) => <ArtifactEditor dark={dark} docId={tab.id} />,
  flow: ({ tab, dark }) => <FlowEditor dark={dark} docId={tab.id} />,
  a2ui: ({ tab }) => <A2UIEditor docId={tab.id} />,
  html: ({ tab }) => <HtmlPreview docId={tab.id} />,
  office: ({ tab, dark }) => <OfficeEditor dark={dark} docId={tab.id} />,
  browser: ({ tab, open }) => <Browser tab={tab} live={open} />,
  file: ({ tab }) => <FilePreview path={tab.id} />,
  diff: ({ tab, threadId, dark }) => <TurnDiffTab threadId={threadId} start={tab.start} end={tab.end} path={tab.path} dark={dark} />,
  files: () => <FilesTab />,
  changes: ({ threadId }) => (threadId ? <ChangesTab threadId={threadId} /> : null),
  artifacts: ({ threadId }) => (threadId ? <ArtifactsTab threadId={threadId} /> : null),
  jobs: () => <JobsTab />
}

/** Every tab kind's body, put together from the pane's own and each feature's. A kind nobody defines is a compile error. */
const bodies: TabBodyMap = { ...coreTabBodies, ...huddleTabBodies, ...sideChatTabBodies, ...subagentTabBodies }

/** What the pane shows for the active tab. */
export function TabBody(p: BodyProps<Tab>) {
  // Correlated by kind, which a lookup by `p.tab.kind` loses: the one cast.
  const Body = bodies[p.tab.kind] as unknown as TabBodyDef<Tab>
  // Keyed by the tab, so switching between two tabs of one kind starts the new one fresh.
  return <Body key={keyOf(p.tab)} {...p} />
}
