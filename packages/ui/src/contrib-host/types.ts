/** What a `contrib/<feature>/renderer.ts` can add to the window. */
import type { ComponentType } from 'react';
import type { AgentEvent, Decision, ThreadMode } from '@mempengy/shared/events';
import type { LucideIcon } from 'lucide-react';
import type { BodyProps, TabInfo } from '@/components/rightpane/tab-def';
import type { ContribTab } from '@/tabs';
import type { Contract, FeatureManifest } from '@mempengy/shared/contrib';
import type { ArtifactKind } from '@mempengy/shared/artifact-kinds';
import type { FileFormat, ThreadRow } from '@mempengy/shared/ipc';
import type { RequestWords } from '@/components/chat/approval-words';

export interface FeatureTab extends TabInfo<ContribTab> {
  /** `contrib:<feature id>`, or `contrib:<feature id>.<name>` when a feature has several. */
  kind: ContribTab['kind'];
  /** The body, fetched when a tab of this kind first opens. */
  load: () => Promise<{ default: ComponentType<BodyProps<ContribTab>> }>;
  /** Buttons at the right of the pane's header while this tab is showing. */
  Actions?: ComponentType<{ tab: ContribTab; threadId: string | null }>;
  /** Present when the tab is offered in the … menu and the empty pane; return false to leave it out. */
  inMenu?: (thread?: ThreadRow, mode?: ThreadMode) => boolean;
  /** Called when a pane closes the tab and no other pane shows it. */
  onClose?: (tab: ContribTab) => void;
  /** The tab the menu and the empty pane open, when it needs more than its kind (an id of its own). */
  create?: (threadId: string) => ContribTab;
  /** The tab that shows an address, when this kind of tab can (a page for a dev server). */
  forAddress?: (url: string, threadId: string) => ContribTab;
  /** The tab's dot keeps pulsing while the tab is the one showing. */
  pulsesWhenActive?: boolean;
  /**
   * The tab's body is a native view, which paints above HTML. A menu opening over it first freezes it into a picture, and
   * thaws it when the menu is gone.
   */
  nativeView?: { freeze: (tab: ContribTab) => Promise<void>; thaw: (tab: ContribTab) => void };
}

/** How a git provider looks and reads in the window: the sign-in dialog, settings, and code review take all their words from here. */
export interface GitProviderView {
  /** The provider's id, as its `gitProviders` entry on the main side. */
  id: string;
  /** What it is called: `GitHub`. */
  name: string;
  /** What a server of it at the company's own address is called, when that differs: `GitHub Enterprise`. */
  selfHostedName?: string;
  icon: ComponentType<{ size?: number; className?: string }>;
  /** What its change requests are called, and how one is numbered: `pull request`, `PR`, `#12`. */
  changeRequest?: { one: string; many: string; short: string; numbered: (number: number) => string };
  /** What each of its review filters is called, by the filter's id. */
  filterLabels?: Record<string, string>;
  /** What a pasted token needs, in one line: `A classic token with the repo scope, or a fine-grained one with read access to code.` */
  tokenHint?: string;
  /** An example address of a server of it: `https://github.example.com`. */
  baseUrlExample?: string;
}

/** How a claimed part of a feature's document reads: one part ("slide 3"), and how many of them ("2 slides"). */
export interface ClaimPartWords {
  label: (name: string) => string;
  count: (count: number) => string;
}

export interface FeatureSettings {
  /** Where the page sits in Settings: with the personal pages, with the system pages, else under Experimental. */
  group?: 'personalize' | 'system';
  label: string;
  blurb: (personaName: string) => string;
  icon: LucideIcon;
  Component: ComponentType;
}

export interface FeatureToggle {
  icon: LucideIcon;
  title: string;
  body: (personaName: string) => string;
  enabled: (placeId: string | null) => boolean;
  setEnabled: (on: boolean, placeId: string | null) => void | Promise<void>;
}

/** [done, while running] wording for a tool's row in the chat; `{x}` is what `subject` returns. */
export type ToolWords = [done: string, doing: string, subject?: (arg: (key: string) => string) => string];

export interface ToolViewProps {
  /** What the agent called the tool with. A model wrote it, so check anything the drawing depends on. */
  args: Record<string, unknown>;
  /** The text the tool returned. */
  output: string;
  /** The chat the call is in. */
  threadId: string | null;
}

export interface ToolView {
  /** The component, fetched when the first such call is drawn. */
  load: () => Promise<{ default: ComponentType<ToolViewProps> }>;
}

/** How a feature's own kind of artifact appears: its icon and names, its editor in the pane, and the buttons in the pane's header. */
export interface FeatureArtifactType {
  icon: (format?: FileFormat) => LucideIcon;
  /** What it is called in a link or a chip, and in the list of a chat's artifacts. */
  noun: (format?: FileFormat) => string;
  /** What it is called in the list of a chat's artifacts, when that differs from `noun`. */
  listNoun?: (format?: FileFormat) => string;
  /** The editor, fetched when the first such artifact opens. */
  load: () => Promise<{ default: ComponentType<{ docId: number; dark: boolean }> }>;
  /** The tab shows it is busy while a tool with this name prefix runs. */
  toolPrefix: string;
  /** The card a link to an artifact of this kind is drawn as, in a document and under the call that made it. */
  LinkCard?: ComponentType<{ id: number; title?: string; className?: string }>;
  /** What the user can start from the pane's "new" menu: a file of each format the feature makes, by the format's name. */
  newEntries?: { what: string; label: string; icon: LucideIcon }[];
  /** Buttons at the right of the pane's header while an artifact of this kind is open. */
  Actions?: ComponentType<{ threadId: string | null; docId: number; format?: FileFormat }>;
}

/** How the card that asks before a tool runs puts the call to the person: see `describeRequest`. */
export interface ApprovalWords {
  /** The argument the edit box holds, when the person may change it before approving. */
  editable?: string;
  describe: (args: Record<string, unknown>, personaName: string) => RequestWords;
}

export interface FeaturePage {
  /** Page id, e.g. `contrib:code-review`. */
  id: `contrib:${string}`;
  label: string;
  icon: LucideIcon;
  /** Modes where this page appears in the sidebar below Plugins (omit for all modes). */
  modes?: readonly ThreadMode[];
  /** Lazily loaded full-page workspace component. */
  load: () => Promise<{ default: ComponentType<{ dark: boolean }> }>;
  /** Optional reactive busy indicator shown as a subtle dot in the sidebar. */
  isBusy?: () => boolean;
}

export interface FeatureCloudBridgeOption {
  /** Capability name registered with the Desktop ClientBridge. */
  capability: string;
  label: string;
  description: string;
}

export interface RendererFeature {
  manifest: FeatureManifest;
  /** Optional Desktop-to-cloud bridge opt-in shown per connected cloud in Settings → Clouds. */
  cloudBridge?: FeatureCloudBridgeOption;
  pages?: FeaturePage[];
  tabs?: FeatureTab[];
  /** How the kinds of artifact this feature owns look and open. */
  artifactTypes?: Partial<Record<ArtifactKind, FeatureArtifactType>>;
  /** An opt-in switch in Settings → Experimental → Features. When a feature also has `settings`, that page only appears while it is on. */
  experimental?: FeatureToggle;
  /** A page in Settings, under Experimental. */
  settings?: FeatureSettings;
  toolWords?: Record<string, ToolWords>;
  /** What the parts the feature's documents are claimed by read as, by the part's prefix (`range` for `range:A1:B4`). */
  claimParts?: Record<string, ClaimPartWords>;
  /** The card that asks before a call of these tools runs. */
  approvalWords?: Record<string, ApprovalWords>;
  /** Components drawn in the chat under a tool's finished call. Each tool needs `view: true` in the manifest. */
  toolViews?: Record<string, ToolView>;
  /** How the git providers this feature brings look in the window. */
  gitProviders?: GitProviderView[];
  /** Runs once when the window loads. */
  start?: () => void;
  /** Stands in for the main process when the interface runs in a plain browser tab. */
  preview?: Record<string, (...args: never[]) => unknown>;
  /** Messages the preview's stand-in agent answers with a canned run: the pattern, and the run's events with the pause before each (ms). */
  /** A file of this feature's kind for the dev preview, where no app reads the real one. */
  fakeFile?: (path: string) => Promise<{ name: string; size: number; mtime: number; bytes: Uint8Array } | undefined>;
  demos?: [pattern: RegExp, play: (threadId: string, message: string) => [number, AgentEvent][]][];
  /** Told of every event the stand-in agent plays, so the feature's window state follows the demo as it would follow a real run. */
  onDemoEvent?: (threadId: string, event: AgentEvent) => void;
  /** What the stand-in agent plays when the user answers a card one of the feature's demos asked, or undefined when the answer is not for this feature. */
  answerDemo?: (threadId: string, decisions: Decision[]) => [number, AgentEvent][] | undefined;
}

/** Type-checks a `RendererFeature.preview` implementation against its declared `Contract<Api, Events>`. */
export function previewFor<Api, Events>(
  _contract: Contract<Api, Events>,
  handlers: {
    [Method in keyof Api]?: Api[Method] extends (...args: infer Args) => infer Result ? (...args: Args) => Result | Promise<Result> : never;
  }
): NonNullable<RendererFeature['preview']> {
  return handlers as unknown as NonNullable<RendererFeature['preview']>;
}
