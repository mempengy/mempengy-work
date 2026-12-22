/**
 * Shell commands that see or drive other apps, which the computer tools do with the user's say-so. This catches the plain cases to
 * point the model the right way; it is not a security boundary.
 */
const AT_COMMAND = String.raw`(?:^|[;&|(]\s*|\bsudo\s+)(?:\S*/)?`;

const PATTERNS = [
  new RegExp(`${AT_COMMAND}(?:screencapture|cliclick)\\b`, 'm'),
  // AppleScript that talks to apps; one that only shows a notification or does sums is left alone.
  new RegExp(`${AT_COMMAND}osascript\\b[\\s\\S]*(?:tell\\s+(?:application|app|process)\\b|keystroke\\b|System Events)`, 'm'),
  // `open` that only starts an app; with a file or an address it is opening that, which is left alone.
  new RegExp(`${AT_COMMAND}open\\s+(?:-[gjn]+\\s+)*-[ab]\\s+(?:"[^"]*"|'[^']*'|[^\\s;&|]+)\\s*(?:$|[;&|)])`, 'm')
];

export const drivesDesktop = (command: string): boolean => PATTERNS.some((pattern) => pattern.test(command));
