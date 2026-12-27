/** Output writers for headless CLI runs: stdout formats, stderr progress, and --out artifacts. */
import { appendFileSync, mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { HeadlessRunResult } from '@mempengy/core/headless/runner';
import type { AgentEvent } from '@mempengy/shared/events';
import type { OutputFormat } from './args';

export interface OutputWriterOptions {
  outDir?: string;
  format: OutputFormat;
  isQuiet: boolean;
  isVerbose: boolean;
  stdout?: NodeJS.WritableStream;
  stderr?: NodeJS.WritableStream;
}

function writeAtomic(filePath: string, content: string): void {
  const tempPath = `${filePath}.tmp-${process.pid}`;
  writeFileSync(tempPath, content, 'utf8');
  renameSync(tempPath, filePath);
}

export function createOutputWriter(options: OutputWriterOptions) {
  const stdout = options.stdout ?? process.stdout;
  const stderr = options.stderr ?? process.stderr;
  const eventsPath = options.outDir ? join(options.outDir, 'events.jsonl') : undefined;
  const responsePath = options.outDir ? join(options.outDir, 'response.md') : undefined;
  const resultPath = options.outDir ? join(options.outDir, 'result.json') : undefined;

  if (options.outDir) {
    mkdirSync(options.outDir, { recursive: true });
    // Start a fresh trajectory file for this run.
    writeFileSync(eventsPath!, '', 'utf8');
  }

  return {
    onEvent(event: AgentEvent): void {
      const record = { ts: new Date().toISOString(), ...event };
      if (eventsPath) {
        appendFileSync(eventsPath, `${JSON.stringify(record)}\n`, 'utf8');
      }

      if (options.format === 'jsonl') {
        stdout.write(`${JSON.stringify(record)}\n`);
      }

      if (!options.isQuiet && options.isVerbose) {
        if (event.type === 'tool_start') {
          stderr.write(`[tool] ${event.call.name}\n`);
        } else if (event.type === 'tool_end' && event.error) {
          stderr.write(`[tool:error] ${event.name}\n`);
        } else if (event.type === 'compacted') {
          stderr.write('[context] compacted\n');
        }
      }
    },

    finish(result: HeadlessRunResult): void {
      const { response, ...summary } = result;
      if (responsePath) {
        writeAtomic(responsePath, response);
      }

      if (resultPath) {
        writeAtomic(resultPath, `${JSON.stringify(summary, null, 2)}\n`);
      }

      if (options.format === 'text') {
        if (response) {
          stdout.write(response.endsWith('\n') ? response : `${response}\n`);
        }
      } else if (options.format === 'json') {
        stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
      }

      if (!options.isQuiet && result.error) {
        stderr.write(`mempengy: ${result.error}\n`);
      }
    }
  };
}
