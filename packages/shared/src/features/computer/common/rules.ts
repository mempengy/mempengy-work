import { defineContract } from '../../../feature-api/contract';
/** Rules about computer use that both the approval policy and the tools read. */

/** The grant for listing apps and windows, which names no single app. */
export const LIST_GRANT = '*list';

/** Mempengy itself (the dev build runs as Electron): an agent that could click here could answer its own permission cards. */
const OWN_APPS = /^(com\.github\.Electron$|com\.mempengy\.)/i;

/**
 * Apps that can do far more than their windows suggest, so each needs its own Allow, for one turn or one chat and never for all
 * chats. Terminals, IDEs and script runners run anything outside the sandbox; browsers are signed in to the user's accounts; the
 * others hold secrets, system settings, or approval buttons of their own. The list cannot be complete.
 */
const HIGH_RISK_APPS: RegExp[] = [
  // Terminals and script runners
  /^com\.apple\.(Terminal|ScriptEditor2|Automator|shortcuts|Console)$/i,
  /^(com\.googlecode\.iterm2|dev\.warp\.|com\.mitchellh\.ghostty|net\.kovidgoyal\.kitty|org\.alacritty|io\.alacritty|com\.github\.wez\.wezterm|co\.zeit\.hyper)/i,
  // Editors and IDEs, which have terminals in them
  /^(com\.microsoft\.VSCode|com\.visualstudio\.|com\.google\.antigravity|com\.todesktop\.|com\.exafunction\.windsurf|dev\.zed\.|com\.sublimetext\.|com\.jetbrains\.|com\.google\.android\.studio|com\.apple\.dt\.)/i,
  // Browsers
  /^(com\.apple\.Safari|com\.google\.Chrome|org\.chromium\.|org\.mozilla\.|com\.microsoft\.edgemac|com\.brave\.|company\.thebrowser\.|com\.operasoftware\.|com\.vivaldi\.)/i,
  // System settings and secrets
  /^com\.apple\.(systempreferences|keychainaccess|Passwords|ActivityMonitor|DiskUtility|SecurityAgent)/i,
  /^(com\.1password\.|com\.agilebits\.|com\.bitwarden\.|com\.lastpass\.|com\.dashlane\.|org\.keepassxc\.)/i,
  // Other agents
  /^(com\.anthropic\.|com\.openai\.)/i
];

/** True for an app no approval opens, including one with no bundle id to check. */
export const isOffLimitsApp = (bundleId: unknown): boolean => typeof bundleId !== 'string' || !bundleId.trim() || OWN_APPS.test(bundleId.trim());

export const isHighRiskApp = (bundleId: unknown): boolean => typeof bundleId === 'string' && HIGH_RISK_APPS.some((app) => app.test(bundleId.trim()));

/** The high-risk apps named in a request for access, from its `high_risk_apps` argument. */
export const highRiskApps = (value: unknown): string[] => (Array.isArray(value) ? value.filter((app): app is string => isHighRiskApp(app)) : []);

/** The setting: ask when the agent wants the computer, let it have it, or never. */
export const COMPUTER_MODES = ['ask', 'always', 'never'] as const;
export type ComputerMode = (typeof COMPUTER_MODES)[number];

/** How long the user's Allow lasts: until the turn ends, for the chat, or for every chat (which changes the setting). */
export type AccessScope = 'turn' | 'chat' | 'always';

/** The tool that asks the user to let a chat use the computer. */
export const REQUEST_ACCESS = 'computer_request_access';

/** The keys that stop the run holding the computer, from whatever app is in front. */
export const STOP_KEYS = '⌃⌥⌘⎋';

/** The window a chat is working in. */
export interface ComputerWindow {
  windowId: number;
  appName: string;
  bundleId: string;
  /** False when it is minimized, hidden or on another Space, where a stream of it may stand still. */
  isOnScreen: boolean;
}

/** The chat that holds the computer, and what it is doing with it. */
export interface ComputerSessionState {
  threadId: string;
  doing: string;
  window?: ComputerWindow;
}

/** What the window asks of the computer feature in the main process. */
export interface ComputerApi {
  /** Whether this computer can be controlled, and which macOS permissions the app has. */
  status: () => ComputerStatus;
  /** Who holds the computer now; changes arrive as the `session` event. */
  session: () => ComputerSessionState | null;
  showApp: () => void;
  openPermission: (which: ComputerPermission) => ComputerStatus;
  mode: () => ComputerMode;
  setMode: (mode: ComputerMode) => ComputerMode;
}

export interface ComputerEvents {
  /** Which chat holds the computer and the window it is working in, or null once it lets go. */
  session: ComputerSessionState | null;
}

const scopeSession = (session: ComputerSessionState | null, scope: (id: string) => string) => session && { ...session, threadId: scope(session.threadId) };

export const computerContract = defineContract<ComputerApi, ComputerEvents>('computer', {
  placement: {
    status: 'desktop',
    session: 'desktop',
    showApp: 'desktop',
    openPermission: 'desktop',
    mode: 'desktop',
    setMode: 'desktop'
  },
  results: { session: scopeSession },
  events: { session: scopeSession }
});

export type ComputerPermission = 'accessibility' | 'screen';

/** Whether this computer can be controlled, and which of the macOS permissions Mempengy has. */
export type ComputerStatus = { supported: boolean } & Record<ComputerPermission, boolean>;
