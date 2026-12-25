/** The policy table in plain words, for the permission picker. */
import { alwaysAsks, mayAsk, type Effect } from './policy';
import type { PermissionMode } from './events';

/** Plain-language names for the effects that can ask. Reading, in-app work, the web and stopping tasks always run, so they are not listed. */
const LABELS: Partial<Record<Effect, string>> = {
  'workspace-write': 'Editing workspace files',
  'document-write': 'Saving Word and Excel files',
  shell: 'Running commands',
  'ui-act': 'Clicking and typing in web pages and other apps',
  'repo-change': 'Git changes and worktrees',
  persist: 'Saving to memory',
  customize: 'Writing and switching skills and plugins',
  install: 'Installing and removing skills, plugins and connectors',
  external: 'Connector (MCP) tools'
};

/** What is left to the call, for the effects that sometimes ask. */
const EXCEPT: Partial<Record<Effect, Partial<Record<PermissionMode, string>>>> = {
  'workspace-write': { edits: 'asks only for config, CI and secret files' },
  shell: {
    ask: 'runs commands on the project’s allowlist',
    edits: 'asks for network access, starting a server, leaving the sandbox, or commands like git push'
  }
};

/** For an effect that can ask: every time, or only for some calls. */
const askingStatus = (effect: Effect, mode: PermissionMode) => (alwaysAsks(effect, mode) ? 'asks' : 'mixed');

/** For the permission picker: what runs by itself, what asks and what depends on the call, in this mode, from the same table the agent is held to. */
export function summarize(mode: PermissionMode): { label: string; status: 'runs' | 'asks' | 'mixed'; except?: string }[] {
  return (Object.keys(LABELS) as Effect[]).map((effect) => ({
    label: LABELS[effect]!,
    status: mayAsk(effect, mode) ? askingStatus(effect, mode) : 'runs',
    except: EXCEPT[effect]?.[mode]
  }));
}
