import { FileDiff, GitCompareArrows, FileText, Files, Globe, LayoutGrid, ListTodo, Monitor, Workflow } from 'lucide-preact'
import { stateOf } from '@/agent'
import { docList } from '@/docs'
import { browserInfo, browserLabel } from '@/browser'
import { runningBackground } from '@/background'
import { officeMeta } from './office-meta'
import type { TabInfoSlice } from './tab-def'

type Core = 'doc' | 'flow' | 'a2ui' | 'html' | 'office' | 'browser' | 'artifacts' | 'files' | 'changes' | 'jobs' | 'file' | 'diff'

const docTitle = (id: number, fallback: string) => docList.value.find((d) => d.id === id)?.title ?? fallback

/** The tabs the pane itself provides: documents, files, changes, the browser and background tasks. */
export const coreTabInfo: TabInfoSlice<Core> = {
  doc: {
    meta: () => ({ icon: FileText, fallback: 'Document' }),
    label: (t) => docTitle(t.id, 'Document'),
    busy: (t, run) => run.toolRunning('artifact_') || (stateOf(run.threadId).status === 'running' && (docList.value.find((d) => d.id === t.id)?.pending ?? 0) > 0)
  },
  flow: { meta: () => ({ icon: Workflow, fallback: 'Flow' }), label: (t) => docTitle(t.id, 'Flow'), busy: (_, run) => run.toolRunning('flow_') },
  a2ui: { meta: () => ({ icon: LayoutGrid, fallback: 'Visual' }), label: (t) => docTitle(t.id, 'Visual'), busy: (_, run) => run.toolRunning('a2ui_') },
  html: { meta: () => ({ icon: Monitor, fallback: 'Canvas' }), label: (t) => docTitle(t.id, 'Canvas'), busy: (_, run) => run.toolRunning('html_') },
  office: {
    meta: (t) => {
      const m = officeMeta(docList.value.find((d) => d.id === t.id)?.format)
      return { icon: m.icon, fallback: m.noun }
    },
    label: (t) => docTitle(t.id, officeMeta(docList.value.find((d) => d.id === t.id)?.format).noun),
    busy: (_, run) => run.toolRunning('office_')
  },
  browser: {
    meta: () => ({ icon: Globe, fallback: 'Browser' }),
    label: (t) => {
      const live = browserInfo.value[t.id]
      return browserLabel({ ...t, ...(live ? { title: live.title || t.title, url: live.url || t.url } : {}) })
    },
    busy: (t) => !!browserInfo.value[t.id]?.busy
  },
  file: { meta: () => ({ icon: FileText, fallback: 'Document' }), label: (t) => t.id.split('/').pop() ?? t.id, busy: (_, run) => run.fileToolRunning() },
  diff: { meta: () => ({ icon: FileDiff, fallback: 'Changes' }), label: (t) => t.path.split('/').pop() ?? t.path, busy: (_, run) => run.fileToolRunning() },
  jobs: { meta: () => ({ icon: ListTodo, fallback: 'Background tasks' }), label: () => 'Background tasks', busy: (_, run) => !!run.threadId && runningBackground(run.threadId) > 0 },
  files: { meta: () => ({ icon: Files, fallback: 'Files' }), label: () => 'Files', busy: (_, run) => run.fileToolRunning() },
  changes: { meta: () => ({ icon: GitCompareArrows, fallback: 'Changes' }), label: () => 'Changes', busy: (_, run) => run.fileToolRunning() },
  artifacts: { meta: () => ({ icon: LayoutGrid, fallback: 'Artifacts' }), label: () => 'Artifacts', busy: (_, run) => run.fileToolRunning() }
}
