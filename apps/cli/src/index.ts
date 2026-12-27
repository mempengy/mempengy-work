#!/usr/bin/env node
/** Headless CLI entrypoint for Mempengy Work (both user use and benchmarking). */
import { createRequire } from 'node:module';
import { profileById, PROFILES } from '@mempengy/core/agent/profiles';
import { createHeadlessModels } from '@mempengy/core/headless/models';
import { mainFeatures } from '@mempengy/features/main';
import { exitCodeForOutcome, runHeadless } from '@mempengy/core/headless/runner';
import { CLI_HELP, CliUsageError, parseCliArgs, resolvePrompt, resolveWorkspace } from './args';
import { createOutputWriter } from './output';
import { COMPUTE_HELP, parseComputeArgs } from './compute';
import { startCompute } from '@mempengy/core/workspace/remote';

const nodeRequire = createRequire(import.meta.url);

function readVersion(): string {
  try {
    const pkg = nodeRequire('../../package.json') as { version?: string };

    return pkg.version ?? '0.0.0';
  } catch {
    return '0.0.0';
  }
}

async function runCompute(argv: string[]): Promise<void> {
  const parsed = parseComputeArgs(argv);
  if (parsed.kind === 'help') {
    process.stdout.write(COMPUTE_HELP);

    return;
  }

  const proxy = process.env.HTTPS_PROXY ?? process.env.https_proxy;
  const { HttpsProxyAgent } = proxy ? await import('https-proxy-agent') : { HttpsProxyAgent: undefined };
  const compute = startCompute({
    hubUrl: parsed.hubUrl,
    credential: parsed.credential,
    dataDir: parsed.dataDir,
    agent: proxy && HttpsProxyAgent ? new HttpsProxyAgent(proxy) : undefined,
    onStatus: (status) => process.stderr.write(`[compute] ${status}\n`),
    onRefused: (reason) => {
      process.stderr.write(`[compute] The server turned this runtime away: ${reason}\n`);
      process.exitCode = 1;
    }
  });
  const stop = () => {
    compute.stop();
    process.exit();
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
}

async function main(): Promise<void> {
  if (process.argv[2] === 'compute') {
    return runCompute(process.argv.slice(3));
  }

  const parsed = parseCliArgs(process.argv.slice(2));
  if (parsed.kind === 'help') {
    process.stdout.write(CLI_HELP);

    return;
  }

  if (parsed.kind === 'version') {
    process.stdout.write(`${readVersion()}\n`);

    return;
  }

  if (!parsed.model) {
    throw new CliUsageError('Missing model. Pass --model <provider:model> or set MEMPENGY_MODEL.');
  }

  const workspace = resolveWorkspace(parsed.workspace);
  const prompt = resolvePrompt(parsed);

  let profile = undefined;
  if (parsed.profile !== 'auto') {
    profile = profileById(parsed.profile);
    if (!profile) {
      throw new CliUsageError(`Unknown profile "${parsed.profile}". Known: auto, ${[...PROFILES.map((item) => item.id), 'base'].join(', ')}`);
    }
  }

  const modelIds = [parsed.model, ...Object.values(parsed.helperModels).filter((id): id is string => !!id)];
  let models;
  try {
    models = await createHeadlessModels(modelIds);
  } catch (e) {
    throw new CliUsageError((e as Error).message);
  }

  const abortController = new AbortController();
  let receivedSignal: 'SIGINT' | 'SIGTERM' | undefined;
  const onSignal = (signal: 'SIGINT' | 'SIGTERM') => {
    if (!receivedSignal) {
      receivedSignal = signal;
      abortController.abort();
    }
  };
  process.on('SIGINT', onSignal);
  process.on('SIGTERM', onSignal);

  const output = createOutputWriter({
    outDir: parsed.outDir,
    format: parsed.format,
    isQuiet: parsed.isQuiet,
    isVerbose: parsed.isVerbose
  });

  try {
    const result = await runHeadless({
      mainFeatures,
      workspace,
      prompt,
      model: parsed.model,
      resolveModel: models.resolveModel,
      facts: models,
      helperModels: Object.keys(parsed.helperModels).length ? parsed.helperModels : undefined,
      profile,
      mode: parsed.mode,
      permission: parsed.permission,
      sandbox: { enabled: parsed.sandbox === 'on', network: parsed.network },
      runBudget: parsed.runBudget,
      timeoutMs: parsed.timeoutSec !== undefined ? Math.round(parsed.timeoutSec * 1000) : undefined,
      signal: abortController.signal,
      onEvent: (event) => output.onEvent(event)
    });

    const finalExitCode = receivedSignal ? exitCodeForOutcome(result.ended, receivedSignal) : result.exitCode;
    const finalResult = finalExitCode === result.exitCode ? result : { ...result, exitCode: finalExitCode };
    output.finish(finalResult);
    process.exitCode = finalExitCode;
  } finally {
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
  }
}

main().catch((e) => {
  const message = e instanceof Error ? e.message : String(e);
  process.stderr.write(`mempengy: ${message}\n`);
  process.exitCode = e instanceof CliUsageError ? 2 : 1;
});
