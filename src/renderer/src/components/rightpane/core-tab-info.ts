import { FileDiff, GitCompareArrows, FileText, Files, Globe, LayoutGrid, ListTodo } from 'lucide-preact';
import { stateOf } from '@/agent';
import { docsOf } from '@/docs';
import { browserInfo, browserLabel } from '@/browser';
import { runningBackground } from '@/background';
import { featureArtifactType } from '@/contrib-host/artifact-types';
import { artifactTypeOf } from '../artifact-types';
import type { TabInfo, TabInfoSlice } from './tab-def';
import { artifactKinds, type ArtifactKind } from '../../../../shared/artifact-kinds';
import type { ArtifactTab } from '@/tabs';
import { copy } from '../../../../themes/active';

type Core = 'browser' | 'artifacts' | 'files' | 'changes' | 'jobs' | 'file' | 'diff';

const docOf = (threadId: string | null, id: number) => docsOf(threadId).find((doc) => doc.id === id);
const docTitle = (threadId: string | null, id: number, fallback: string) => docOf(threadId, id)?.title ?? fallback;

/** The tabs the pane itself provides: documents, files, changes, the browser and background tasks. */
/** How a tab of one kind of artifact looks: the kind's own icon and noun, the chat's title for it, and a dot while its tools run. */
const artifactInfo = (kind: ArtifactKind): TabInfo<ArtifactTab> => ({
  meta(tab, threadId) {
    const type = artifactTypeOf(kind);
    const format = docOf(threadId, tab.id)?.format;

    return { icon: type.Icon(format), fallback: type.noun(format) };
  },
  label: (tab, threadId) => docTitle(threadId, tab.id, artifactTypeOf(kind).noun(docOf(threadId, tab.id)?.format)),
  busy: (tab, run) =>
    run.toolRunning(featureArtifactType(kind)?.toolPrefix ?? (kind === 'doc' ? 'artifact_' : `${kind}_`)) ||
    (kind === 'doc' && stateOf(run.threadId).status === 'running' && (docOf(run.threadId, tab.id)?.pending ?? 0) > 0)
});

/** Every kind of artifact has a tab, whoever supplies it. */
const artifactTabInfo = Object.fromEntries(artifactKinds().map((kind) => [kind, artifactInfo(kind)])) as unknown as TabInfoSlice<ArtifactKind>;

export const coreTabInfo: TabInfoSlice<Core> & TabInfoSlice<ArtifactKind> = {
  ...artifactTabInfo,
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
