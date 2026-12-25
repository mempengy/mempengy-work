import { FileDiff, GitCompareArrows, FileText, Files, Globe, LayoutGrid, ListTodo, Monitor, Workflow } from 'lucide-preact';
import { stateOf } from '@/agent';
import { docsOf } from '@/docs';
import { browserInfo, browserLabel } from '@/browser';
import { runningBackground } from '@/background';
import { featureArtifactType } from '@/contrib-host/artifact-types';
import { artifactTypeOf } from '../artifact-types';
import type { TabInfoSlice } from './tab-def';
import { copy } from '../../../../themes/active';

type Core = 'doc' | 'flow' | 'a2ui' | 'html' | 'office' | 'browser' | 'artifacts' | 'files' | 'changes' | 'jobs' | 'file' | 'diff';

const docOf = (threadId: string | null, id: number) => docsOf(threadId).find((doc) => doc.id === id);
const docTitle = (threadId: string | null, id: number, fallback: string) => docOf(threadId, id)?.title ?? fallback;

/** The tabs the pane itself provides: documents, files, changes, the browser and background tasks. */
export const coreTabInfo: TabInfoSlice<Core> = {
  doc: {
    meta: () => ({ icon: FileText, fallback: copy.editor.kind.document }),
    label: (tab, threadId) => docTitle(threadId, tab.id, copy.editor.kind.document),
    busy: (tab, run) => run.toolRunning('artifact_') || (stateOf(run.threadId).status === 'running' && (docOf(run.threadId, tab.id)?.pending ?? 0) > 0)
  },
  flow: {
    meta: () => ({ icon: Workflow, fallback: copy.editor.kind.flow }),
    label: (tab, threadId) => docTitle(threadId, tab.id, copy.editor.kind.flow),
    busy: (_, run) => run.toolRunning(featureArtifactType('flow')?.toolPrefix ?? 'flow_')
  },
  a2ui: {
    meta: () => ({ icon: LayoutGrid, fallback: copy.editor.kind.visual }),
    label: (tab, threadId) => docTitle(threadId, tab.id, copy.editor.kind.visual),
    busy: (_, run) => run.toolRunning(featureArtifactType('a2ui')?.toolPrefix ?? 'a2ui_')
  },
  html: {
    meta: () => ({ icon: Monitor, fallback: copy.editor.kind.canvas }),
    label: (tab, threadId) => docTitle(threadId, tab.id, copy.editor.kind.canvas),
    busy: (_, run) => run.toolRunning(featureArtifactType('html')?.toolPrefix ?? 'html_')
  },
  office: {
    meta: (tab, threadId) => {
      const type = artifactTypeOf('office');
      const format = docOf(threadId, tab.id)?.format;

      return { icon: type.Icon(format), fallback: type.noun(format) };
    },
    label: (tab, threadId) => docTitle(threadId, tab.id, artifactTypeOf('office').noun(docOf(threadId, tab.id)?.format)),
    busy: (_, run) => run.toolRunning(featureArtifactType('office')?.toolPrefix ?? 'office_')
  },
  browser: {
    meta: () => ({ icon: Globe, fallback: copy.pane.tabs.browserShort }),
    label: (tab) => {
      const live = browserInfo.value[tab.id];

      return browserLabel({ ...tab, ...(live ? { title: live.title || tab.title, url: live.url || tab.url } : {}) });
    },
    busy: (tab) => !!browserInfo.value[tab.id]?.busy
  },
  file: {
    meta: () => ({ icon: FileText, fallback: copy.editor.kind.document }),
    label: (tab) => tab.id.split('/').pop() ?? tab.id,
    busy: (_, run) => run.fileToolRunning()
  },
  diff: {
    meta: () => ({ icon: FileDiff, fallback: copy.pane.tabs.changes }),
    label: (tab) => tab.path.split('/').pop() ?? tab.path,
    busy: (_, run) => run.fileToolRunning()
  },
  jobs: {
    meta: () => ({ icon: ListTodo, fallback: copy.pane.tabs.jobs }),
    label: () => copy.pane.tabs.jobs,
    busy: (_, run) => !!run.threadId && runningBackground(run.threadId) > 0
  },
  files: { meta: () => ({ icon: Files, fallback: copy.pane.tabs.files }), label: () => copy.pane.tabs.files, busy: (_, run) => run.fileToolRunning() },
  changes: {
    meta: () => ({ icon: GitCompareArrows, fallback: copy.pane.tabs.changes }),
    label: () => copy.pane.tabs.changes,
    busy: (_, run) => run.fileToolRunning()
  },
  artifacts: {
    meta: () => ({ icon: LayoutGrid, fallback: copy.pane.tabs.artifacts }),
    label: () => copy.pane.tabs.artifacts,
    busy: (_, run) => run.fileToolRunning()
  }
};
