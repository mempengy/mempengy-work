import { askTools } from '../agent/tools/ask-tools';
// Dev only (PENGY_SPIKE=e2e): one real task against the user's connected model, in a throwaway workspace.
// Uses the real settings and Keychain-encrypted keys. Never prints keys. Auto-approves tool calls.
import { BrowserWindow, app, safeStorage } from 'electron';
import { existsSync, mkdtempSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AgentService } from '../agent/service';
import { ProviderRegistry, createBuiltinProviders } from '../agent/providers';
import { Settings } from '../settings';
import { ThreadStore } from '../db';
import { ArtifactStore } from '../artifacts';
import { CommentStore } from '../comments';
import { BrowserManager } from '../browser/manager';
import { browserTools } from '../browser/tools';
import { artifactTools } from '../agent/tools/artifact-tools';
import type { AppPaths } from '../paths';
import type { AgentEvent, PermissionMode } from '../../shared/events';

export async function runE2e(paths: AppPaths) {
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
  const want = process.env['PENGY_E2E_MODEL'];
  const model = want ?? pub.activeModel;
  console.log(
    'E2E> connected providers:',
    Object.entries(pub.keys)
      .filter(([, value]) => value)
      .map(([key]) => key)
      .join(',') || 'none',
    '| models:',
    pub.models.length,
    '| using:',
    model || 'none'
  );
  if (!model) {
    return app.exit(2);
  }

  const ws = mkdtempSync(join(tmpdir(), 'pengy-e2e-'));
  const ts = new ThreadStore(':memory:');
  const th = ts.create(ws, model, 'e2e');
  const store = new ArtifactStore(ts.db);
  const cs = new CommentStore(ts.db);
  const win = new BrowserWindow({ width: 900, height: 700, show: false });
  const bm = new BrowserManager(
    win,
    (e) => e.type !== 'state' && console.log('E2E> browser event', e.type, e.id, ('byAgent' in e ? e.byAgent : undefined) ?? '')
  );
  const spill = mkdtempSync(join(tmpdir(), 'pengy-spill-'));
  const limit = Number(process.env['PENGY_E2E_LIMIT'] ?? 0);
  const svc = new AgentService({
    resolveModel: (id) => providers.resolveModel(id),
    tools: () => [...artifactTools(store, cs), ...browserTools(() => bm), ...askTools()],
    spillDir: spill,
    contextOverrides: () => (limit ? { [model]: limit } : {})
  });
  const runOptions = { threadId: th.id, workspace: ws, model, permission: (process.env['PENGY_E2E_PERMISSION'] as PermissionMode | undefined) ?? 'ask' };
  const evs: AgentEvent[] = [];
  let summaryChars = 0;
  let thoughtChars = 0;
  const emit = (e: AgentEvent) => {
    evs.push(e);
    if (e.type === 'usage') {
      console.log('E2E> usage', e.input, 'of', e.limit);
    }

    if (e.type === 'compacted') {
      console.log('E2E> COMPACTED', JSON.stringify((e.summary ?? '').slice(0, 120)));
    }

    if (e.type === 'summary_token') {
      summaryChars += e.text.length;
    }

    if (e.type === 'thought') {
      thoughtChars += e.text.length;
    }

    if (e.type === 'artifact_draft') {
      console.log('E2E> draft', e.heading, e.markdown.length);
    }

    if (e.type === 'tool_start') {
      console.log('E2E> tool_start', e.call.name, JSON.stringify(e.call.args).slice(0, 120));
    }

    if (e.type === 'tool_end') {
      console.log('E2E> tool_end', e.name, e.error ? '(error)' : '', JSON.stringify(e.output.slice(0, 100)));
    }

    if (e.type === 'interrupt') {
      console.log('E2E> interrupt', e.requests.map((request) => request.call.name).join(','));
    }

    if (e.type === 'error') {
      console.log('E2E> ERROR', e.message.slice(0, 300));
    }

    if (e.type === 'todos') {
      console.log('E2E> todos', e.todos.map((todo) => todo.status[0]).join(''));
    }
  };

  const prompt =
    process.env['PENGY_E2E_PROMPT'] ??
    'Create a file named hello.txt containing exactly: hi from pengy. Then run the shell command `ls` and tell me what it printed. Keep your answer to one sentence.';
  const t0 = Date.now();
  let content: string | unknown[] = prompt;
  const att = process.env['PENGY_E2E_ATTACH'];
  if (att) {
    const { AttachmentStore } = await import('../attachments');
    const st = new AttachmentStore(mkdtempSync(join(tmpdir(), 'pengy-att-')));
    const bytes = readFileSync(att);
    const attachment = st.add(att.split('/').pop()!, att.endsWith('.png') ? 'image/png' : 'text/plain', bytes);
    content = await st.content(prompt, [attachment]);
  }

  await svc.send(runOptions, content, emit);
  for (let round = 0; round < 6; round++) {
    const last = [...evs].reverse().find((e) => e.type === 'run_end');
    if (!last || last.type !== 'run_end' || last.reason !== 'interrupted') {
      break;
    }

    const ask = [...evs].reverse().find((e) => e.type === 'ask') as Extract<AgentEvent, { type: 'ask' }> | undefined;
    const pending = [...evs].reverse().find((e) => e.type === 'interrupt') as Extract<AgentEvent, { type: 'interrupt' }> | undefined;
    evs.length = 0;
    if (ask) {
      console.log(
        'E2E> ask',
        JSON.stringify(ask.questions.map((question) => [question.header, question.multiSelect, question.options.map((option) => option.label)]))
      );
      const skip = process.env['PENGY_E2E_SKIP'] === '1';
      await svc.answer(
        runOptions,
        skip
          ? null
          : ask.questions.map((question) => ({
              question: question.question,
              selected: question.options[0] ? [question.options[0].label] : [],
              text: question.options[0] ? undefined : 'Acme Cloud'
            })),
        emit
      );
    } else if (pending) {
      await svc.resume(
        runOptions,
        pending.requests.map(() => ({ type: 'approve' as const })),
        emit
      );
    } else {
      break;
    }
  }

  if (process.env['PENGY_E2E_TITLE']) {
    console.log('E2E> title:', JSON.stringify(await svc.title(runOptions.threadId, model, prompt)));
  }

  const second = process.env['PENGY_E2E_SECOND'];
  if (second) {
    evs.length = 0;
    if (process.env['PENGY_E2E_ARM']) {
      await svc.compact(runOptions, emit);
    }

    await svc.send(runOptions, second, emit);
    console.log(
      'E2E> second reply:',
      JSON.stringify(
        evs
          .flatMap((e) => (e.type === 'token' ? [e.text] : []))
          .join('')
          .slice(0, 300)
      )
    );
  }

  console.log('E2E> workspace files:', readdirSync(ws).join(',') || '(none)', '| spill files:', readdirSync(spill, { recursive: true }).join(',') || '(none)');
  const art = store.get(th.id);
  if (art) {
    console.log('E2E> artifact:', art.title, `v${art.version}`, JSON.stringify(art.markdown.slice(0, 300)));
  }

  for (const change of cs.list(th.id)) {
    console.log('E2E> comment', change.id, change.parentId, change.author, change.resolved ? 'resolved' : 'open', JSON.stringify(change.body.slice(0, 80)));
  }

  const file = join(ws, 'hello.txt');
  console.log('E2E> hello.txt exists:', existsSync(file), existsSync(file) ? JSON.stringify(readFileSync(file, 'utf8')) : '');
  console.log('E2E> final run_end:', JSON.stringify(evs.filter((e) => e.type === 'run_end').at(-1)), `${Math.round((Date.now() - t0) / 1000)}s`);
  console.log(
    'E2E> reply:',
    JSON.stringify(
      evs
        .flatMap((e) => (e.type === 'token' ? [e.text] : []))
        .join('')
        .slice(0, 300)
    )
  );
  for (const tab of bm.list(th.id)) {
    console.log('E2E> tab', tab.id, JSON.stringify(tab.title), tab.url);
  }

  console.log('E2E> streamed: thought chars', thoughtChars, '| summary chars', summaryChars);
  bm.destroy();
  app.exit(0);
}
