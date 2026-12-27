/**
 * Makes a pipeline fail when any command in it fails, where the shell can. By default the status is the last command's, so
 * `mvn compile | grep ERROR | head` reports success while the build failed. The setting is tried in a subshell first because
 * some `sh` programs refuse it, and a refusal there would end the whole command.
 */
export const withPipefail = (command: string) => `if (set -o pipefail) 2>/dev/null; then set -o pipefail; fi\n${command}`;
