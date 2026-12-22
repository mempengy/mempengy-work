/** Rules about computer use that both the approval policy and the tools read. */

/** The grant for listing apps and windows, which names no single app. */
export const LIST_GRANT = '*list';

/**
 * Apps the agent may never see or control, whatever the user approves. Terminals, IDEs and script runners would run anything outside
 * the sandbox; browsers have their own tools; the others hold secrets, system settings, or approval buttons of their own.
 * The list cannot be complete, which is why every other app still asks.
 */
const REFUSED_APPS: RegExp[] = [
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
  // Other agents, and Mempengy itself (the dev build runs as Electron)
  /^(com\.anthropic\.|com\.openai\.|com\.github\.Electron$|com\.mempengy\.)/i
];

/** True for an app that is off limits, including one with no bundle id to check. */
export const refusedApp = (bundleId: unknown): boolean =>
  typeof bundleId !== 'string' || !bundleId.trim() || REFUSED_APPS.some((refused) => refused.test(bundleId.trim()));

/** The setting: ask when the agent wants the computer, let it have it, or never. */
export const COMPUTER_MODES = ['ask', 'always', 'never'] as const;
export type ComputerMode = (typeof COMPUTER_MODES)[number];

/** How long the user's Allow lasts: until the turn ends, for the chat, or for every chat (which changes the setting). */
export type AccessScope = 'turn' | 'chat' | 'always';

/** The tool that asks the user to let a chat use the computer. */
export const REQUEST_ACCESS = 'computer_request_access';

/** What each computer tool can do, for the policy table. */
export const COMPUTER_TOOL_EFFECTS = {
  computer_request_access: 'computer-access',
  computer_list: 'screen-read',
  computer_look: 'screen-read',
  computer_zoom: 'screen-read',
  computer_open_app: 'computer-act',
  computer_click: 'computer-act',
  computer_drag: 'computer-act',
  computer_scroll: 'computer-act',
  computer_type: 'computer-act',
  computer_key: 'computer-act',
  computer_set_value: 'computer-act',
  computer_do: 'computer-act',
  computer_menu: 'computer-act'
} as const;
