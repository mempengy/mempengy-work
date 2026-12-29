import { askTools } from '@mempengy/core/agent/tools/ask-tools';
// Dev only (PENGY_SPIKE=e2e): one real task against the user's connected model, in a throwaway workspace.
// Uses the real settings and Keychain-encrypted keys. Never prints keys. Auto-approves tool calls.
import { BrowserWindow, app, safeStorage } from 'electron';
import { existsSync, mkdtempSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AgentService } from '@mempengy/core/agent/service';
import { ProviderRegistry, createBuiltinProviders } from '@mempengy/core/agent/providers';
import { Settings } from '@mempengy/core/settings';
import { DatabaseArtifacts } from '@mempengy/core/data/database/artifacts';
import { createDatabaseData } from '@mempengy/core/data/database';
import { openAppDatabase } from '@mempengy/core/domains';
import { storageRegistry } from '@mempengy/core/storage';
import { ArtifactStore } from '@mempengy/core/artifacts';
import { DatabaseComments } from '@mempengy/core/data/database/comments';
import type { MainFeature } from '@mempengy/core/contrib-host/types';
import { artifactTools } from '@mempengy/core/agent/tools/artifact-tools';
import type { AppPaths } from '@mempengy/core/paths';
import type { PermissionMode } from '@mempengy/shared/events';
import { answerInterrupts, createRecorder, replyOf } from './e2e-run';

/** The user's own settings and connected providers, and the model to run on. */
function connect(paths: AppPaths) {
  const builtinProviders = createBuiltinProviders();
  const settings = new Settings(
    paths.config,
    {
      available: () => safeStorage.isEncryptionAvailable(),
      encrypt: (plainText) => safeStorage.encryptString(plainText).toString('base64'),
      decrypt: (encryptedText) => safeStorage.decryptString(Buffer.from(encryptedText, 'base64'))
    },
    undefined,
    () => builtinProviders.map((provider) => provider.meta)
  );
  const providers = new ProviderRegistry(settings, { providers: builtinProviders });
  const pub = settings.public();
  const model = process.env['PENGY_E2E_MODEL'] ?? pub.activeModel;
  const connected = Object.entries(pub.keys)
    .filter(([, value]) => value)
    .map(([key]) => key)
    .join(',');
  console.log('E2E> connected providers:', connected || 'none', '| models:', pub.models.length, '| using:', model || 'none');

  return { providers, model };
}

/** A throwaway chat and workspace, with an agent that has the document and ask tools, and the tools features bring for it. */
async function createWorkbench(providers: ProviderRegistry, model: string, mainFeatures: readonly MainFeature[]) {
  const ws = mkdtempSync(join(tmpdir(), 'pengy-e2e-'));
  const appDb = await openAppDatabase(await storageRegistry.openDatabase('sqlite::memory:'));
  const th = await createDatabaseData(appDb).threads.create({
    title: 'e2e',
    titleSource: 'user',
    workspace: ws,
    model,
    projectId: null,
    parentId: null,
    workspaceId: null,
    mode: 'work',
    permission: null,
    sandbox: null
  });
  const store = new ArtifactStore(new DatabaseArtifacts(appDb, storageRegistry.createLazyBlobStore('memory:')));
  const cs = new DatabaseComments(appDb);
  const win = new BrowserWindow({ width: 900, height: 700, show: false });
  const benches = await Promise.all(mainFeatures.flatMap((feature) => (feature.devBench ? [feature.devBench(win)] : [])));
  const spill = mkdtempSync(join(tmpdir(), 'pengy-spill-'));
  const limit = Number(process.env['PENGY_E2E_LIMIT'] ?? 0);
  const svc = new AgentService({
    resolveModel: (id) => providers.resolveModel(id),
    tools: () => [...artifactTools(store, cs), ...benches.flatMap((bench) => bench.tools()), ...askTools()],
    spillDir: spill,
    contextOverrides: () => (limit ? { [model]: limit } : {})
  });
  const runOptions = { threadId: th.id, workspace: ws, model, permission: (process.env['PENGY_E2E_PERMISSION'] as PermissionMode | undefined) ?? 'ask' };

  return { ws, store, cs, benches, spill, svc, runOptions };
}

/** The prompt, with the file named in PENGY_E2E_ATTACH attached to it. */
async function contentFor(prompt: string): Promise<string | unknown[]> {
  const att = process.env['PENGY_E2E_ATTACH'];
  if (!att) {
    return prompt;
  }

  const { AttachmentStore } = await import('@mempengy/core/attachments');
  const { DatabaseAttachments } = await import('@mempengy/core/data/database/attachments');
  const dir = mkdtempSync(join(tmpdir(), 'pengy-att-'));
  const st = new AttachmentStore(new DatabaseAttachments(storageRegistry.createLazyBlobStore(`file:${dir}`)));
  const bytes = readFileSync(att);
  const attachment = await st.add(att.split('/').pop()!, att.endsWith('.png') ? 'image/png' : 'text/plain', bytes);

  return st.content(prompt, [attachment]);
}

/** What the run left behind: files, the document, comments and what the features' tools left. */
async function report({ ws, store, cs, benches, spill, runOptions }: Awaited<ReturnType<typeof createWorkbench>>) {
  const { threadId } = runOptions;
  console.log('E2E> workspace files:', readdirSync(ws).join(',') || '(none)', '| spill files:', readdirSync(spill, { recursive: true }).join(',') || '(none)');
  const art = await store.get(threadId);
  if (art) {
    console.log('E2E> artifact:', art.title, `v${art.version}`, JSON.stringify(art.markdown.slice(0, 300)));
  }

  for (const change of await cs.list(threadId)) {
    console.log('E2E> comment', change.id, change.parentId, change.author, change.resolved ? 'resolved' : 'open', JSON.stringify(change.body.slice(0, 80)));
  }

  const file = join(ws, 'hello.txt');
  console.log('E2E> hello.txt exists:', existsSync(file), existsSync(file) ? JSON.stringify(readFileSync(file, 'utf8')) : '');
  for (const line of benches.flatMap((bench) => bench.report(threadId))) {
    console.log('E2E>', line);
  }
}

export async function runE2e(paths: AppPaths, mainFeatures: readonly MainFeature[]) {
  const { providers, model } = connect(paths);
  if (!model) {
    return app.exit(2);
  }

  const bench = await createWorkbench(providers, model, mainFeatures);
  const { svc, runOptions, benches } = bench;
  const { events, streamed, emit } = createRecorder();
  const prompt =
    process.env['PENGY_E2E_PROMPT'] ??
    'Create a file named hello.txt containing exactly: hi from pengy. Then run the shell command `ls` and tell me what it printed. Keep your answer to one sentence.';
  const t0 = Date.now();
  await svc.send(runOptions, await contentFor(prompt), emit);
  await answerInterrupts(svc, runOptions, events, emit);
  if (process.env['PENGY_E2E_TITLE']) {
    console.log('E2E> title:', JSON.stringify(await svc.title(runOptions.threadId, model, prompt)));
  }

  const second = process.env['PENGY_E2E_SECOND'];
  if (second) {
    events.length = 0;
    if (process.env['PENGY_E2E_ARM']) {
      await svc.compact(runOptions, emit);
    }

    await svc.send(runOptions, second, emit);
    console.log('E2E> second reply:', JSON.stringify(replyOf(events)));
  }

  report(bench);
  console.log('E2E> final run_end:', JSON.stringify(events.filter((e) => e.type === 'run_end').at(-1)), `${Math.round((Date.now() - t0) / 1000)}s`);
  console.log('E2E> reply:', JSON.stringify(replyOf(events)));
  console.log('E2E> streamed: thought chars', streamed.thoughtChars, '| summary chars', streamed.summaryChars);
  benches.forEach((feature) => feature.destroy());
  app.exit(0);
}
