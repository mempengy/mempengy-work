import { Puzzle } from 'lucide-preact';
import { isContribTab, type ContribTab, type CoreTab, type Tab } from '@/tabs';
import { featureTab } from '@/contrib-host/registry';
import { coreTabInfo } from './core-tab-info';
import { huddleTabInfo } from '@/huddle/tabs';
import { sideChatTabInfo } from '@/side-chats/tabs';
import { subagentTabInfo } from '@/subagents/tabs';
import type { RunInfo, TabInfo, TabInfoMap } from './tab-def';

/** Every tab kind's look, put together from the pane's own and each feature's. A kind nobody defines is a compile error. */
const info: TabInfoMap = { ...coreTabInfo, ...huddleTabInfo, ...sideChatTabInfo, ...subagentTabInfo };

/** A saved tab of a feature that has since been removed keeps a plain name, so it can still be closed. */
const gone: TabInfo<ContribTab> = {
  meta: (t) => ({ icon: Puzzle, fallback: t.kind.slice('contrib:'.length) }),
  label: (t) => t.title ?? t.kind.slice('contrib:'.length),
  busy: () => false
};

// The map is correlated by kind, which the type system cannot follow through a lookup by `t.kind`: this is the one cast.
const infoOf = <T extends Tab>(t: T) => (isContribTab(t) ? (featureTab(t.kind) ?? gone) : info[(t as CoreTab).kind]) as unknown as TabInfo<T>;

export const tabMeta = (t: Tab) => infoOf(t).meta(t);
export const labelOf = (t: Tab): string => infoOf(t).label(t);
/** Whether the agent is using this tab now (it gets a dot while it is in the background). */
export const tabBusy = (t: Tab, run: RunInfo): boolean => infoOf(t).busy(t, run);
