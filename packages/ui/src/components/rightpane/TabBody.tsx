import type { ComponentType } from 'react';
import { Suspense, lazy } from 'react';
import { artifactKinds, type ArtifactKind } from '@mempengy/shared/artifact-kinds';
import type { ArtifactTab, ContribTab, CoreTab, Tab } from '@/tabs';
import { isContribTab, keyOf } from '@/tabs';
import { featureArtifactType } from '@/contrib-host/artifact-types';
import { featureTab } from '@/contrib-host/registry';
import { ChangesTab } from './ChangesTab';
import { FilesTab } from './FilesTab';
import { JobsTab } from './JobsTab';
import { ArtifactsTab } from './ArtifactsTab';
import { sideChatTabBodies } from '@/side-chats/tab-bodies';
import { subagentTabBodies } from '@/subagents/tab-bodies';
import { LoadingSpinner } from '../ui/loading';
import type { BodyProps, TabBodyDef, TabBodyMap, TabBodySlice } from './tab-def';

// The heavy bodies (rich text, flow canvas, file and diff viewers) are fetched when a tab of that kind first opens, not at start-up.
const lazyBody = <Props extends object>(load: () => Promise<{ default: ComponentType<Props> }>) => {
  const Body = lazy(load);

  return (props: Props) => (
    <Suspense
      fallback={
        <div className="grid h-full place-items-center">
          <LoadingSpinner />
        </div>
      }
    >
      <Body {...props} />
    </Suspense>
  );
};

const ArtifactEditor = lazyBody<{ dark: boolean; docId: number }>(() => import('../ArtifactEditor').then((module) => ({ default: module.ArtifactEditor })));
/** The editor of a kind of artifact that a feature owns, fetched when the first one opens. */
const featureEditor = (kind: ArtifactKind) =>
  lazyBody<{ dark: boolean; docId: number }>(() => {
    const load = featureArtifactType(kind)?.load;

    return load ? load() : Promise.resolve({ default: () => null });
  });
const FilePreview = lazyBody<{ path: string }>(() => import('../FilePreview').then((module) => ({ default: module.FilePreview })));
const TurnDiffTab = lazyBody<{ dark: boolean; threadId: string | null; start: string; end: string; path: string }>(() =>
  import('./TurnDiffTab').then((module) => ({ default: module.TurnDiffTab }))
);

type Core = 'artifacts' | 'files' | 'changes' | 'jobs' | 'workspaceFile' | 'diff';

/** The tabs the pane itself provides. */
/** The body of a tab of one kind of artifact: the document's editor, or the editor its feature supplies. */
const artifactBody = (kind: ArtifactKind): TabBodyDef<ArtifactTab> => {
  const Editor = kind === 'doc' ? ArtifactEditor : featureEditor(kind);

  return ({ tab, dark }) => <Editor dark={dark} docId={tab.id} />;
};

const artifactBodies = Object.fromEntries(artifactKinds().map((kind) => [kind, artifactBody(kind)])) as unknown as TabBodySlice<ArtifactKind>;

const coreTabBodies: TabBodySlice<Core> & TabBodySlice<ArtifactKind> = {
  ...artifactBodies,
  workspaceFile: ({ tab }) => <FilePreview path={tab.id} />,
  diff: ({ tab, threadId, dark }) => <TurnDiffTab threadId={threadId} start={tab.start} end={tab.end} path={tab.path} dark={dark} />,
  files: () => <FilesTab />,
  changes: ({ threadId }) => (threadId ? <ChangesTab threadId={threadId} /> : null),
  artifacts: ({ threadId }) => (threadId ? <ArtifactsTab threadId={threadId} /> : null),
  jobs: () => <JobsTab />
};

/** Every tab kind's body, put together from the pane's own and each feature's. A kind nobody defines is a compile error. */
const bodies: TabBodyMap = { ...coreTabBodies, ...sideChatTabBodies, ...subagentTabBodies };

const featureBodies = new Map<ContribTab['kind'], TabBodyDef<ContribTab>>();

/** A feature's body, made lazy once so its state is not reset on every render. */
function featureBody(kind: ContribTab['kind']): TabBodyDef<ContribTab> | undefined {
  const known = featureBodies.get(kind);
  if (known) {
    return known;
  }

  const tab = featureTab(kind);
  if (!tab) {
    return undefined;
  }

  const body = lazyBody<BodyProps<ContribTab>>(tab.load);
  featureBodies.set(kind, body);

  return body;
}

/** What the pane shows for the active tab. */
export function TabBody(props: BodyProps<Tab>) {
  // Correlated by kind, which a lookup by `p.tab.kind` loses: the one cast.
  const Body = (isContribTab(props.tab) ? featureBody(props.tab.kind) : bodies[(props.tab as CoreTab).kind]) as unknown as TabBodyDef<Tab> | undefined;

  // Keyed by the tab, so switching between two tabs of one kind starts the new one fresh.
  return Body ? <Body key={keyOf(props.tab)} {...props} /> : null;
}
