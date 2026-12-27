/** Reading a background job's output: what both the main process and the interface need to know about its lines. */

// oxlint-disable-next-line no-control-regex -- terminal escape sequences start with a control character
const ESCAPES = /\x1b(?:\[[0-9;?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\))/g;

const ERROR_LINE = /\b(?:ERROR|FATAL|FAILED|FAILURE)\b|^\s*(?:error|fatal)\b|\berror(?: TS\d+)?:|\b\w*(?:Error|Exception):|^Traceback\b/;
const WARNING_LINE = /\b(?:WARN|WARNING)\b|^\s*warn(?:ing)?\b|\bwarning(?: TS\d+)?:/i;

export const isErrorLine = (line: string): boolean => ERROR_LINE.test(line);
export const isWarningLine = (line: string): boolean => !isErrorLine(line) && WARNING_LINE.test(line);

/** The output as lines of plain text: no color codes, and a line redrawn with a carriage return shows as it ended up. */
export function toLines(output: string): string[] {
  const lines = output
    .replace(ESCAPES, '')
    .split('\n')
    .map((line) => {
      const trimmed = line.replace(/\r+$/, '');

      return trimmed.slice(trimmed.lastIndexOf('\r') + 1);
    });

  if (lines.at(-1) === '') {
    lines.pop();
  }

  return lines;
}
