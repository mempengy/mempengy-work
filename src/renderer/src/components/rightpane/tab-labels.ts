import { Puzzle } from 'lucide-preact';
import { isContribTab, type ContribTab, type CoreTab, type Tab } from '@/tabs';
import { featureTab } from '@/contrib-host/registry';
import { coreTabInfo } from './core-tab-info';
import { huddleTabInfo } from '@/huddle/tabs';
import { sideChatTabInfo } from '@/side-chats/tabs';
import { subagentTabInfo } from '@/subagents/tabs';
import type { RunInfo, TabInfo, TabInfoMap } from './tab-def';

/** Every tab kind's look, put together from the pane's own and each feature's. A kind nobody defines is a compile error. */
const tabInfo: TabInfoMap = { ...coreTabInfo, ...huddleTabInfo, ...sideChatTabInfo, ...subagentTabInfo };

/** A saved tab of a feature that has since been removed keeps a plain name, so it can still be closed. */
const gone: TabInfo<ContribTab> = {
  meta: (tab) => ({ icon: Puzzle, fallback: tab.kind.slice('contrib:'.length) }),
  label: (tab) => tab.title ?? tab.kind.slice('contrib:'.length),
  busy: () => false
};

// The map is correlated by kind, which the type system cannot follow through a lookup by `t.kind`: this is the one cast.
const infoOf = <Kind extends Tab>(tab: Kind) =>
  (isContribTab(tab) ? (featureTab(tab.kind) ?? gone) : tabInfo[(tab as CoreTab).kind]) as unknown as TabInfo<Kind>;

export const tabMeta = (tab: Tab, threadId: string | null) => infoOf(tab).meta(tab, threadId);
export const labelOf = (tab: Tab, threadId: string | null): string => infoOf(tab).label(tab, threadId);
/** Whether the agent is using this tab now (it gets a dot while it is in the background). */
export const tabBusy = (tab: Tab, run: RunInfo): boolean => infoOf(tab).busy(tab, run);
