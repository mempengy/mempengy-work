// After npm run build, run node bench/startup.mjs [pairs=5] [chatCount=0] [turns=0] [probeSeconds=0].
// All profiles are temporary. A fresh launch has an empty compile cache.
import { spawnSync } from 'node:child_process';
import { constants, copyFileSync, cpSync, existsSync, mkdirSync, statSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import electron from 'electron';

// Seed outside the timed process. Both profiles use the same migrated schema and no provider credentials.
async function seed(root, count, turns) {
  const { DatabaseSync } = await import('node:sqlite');
  const { drizzle } = await import('drizzle-orm/node-sqlite');
  const { migrate } = await import('drizzle-orm/node-sqlite/migrator');
  const history = join(root, 'private/history');
  mkdirSync(history, { recursive: true });
  const db = new DatabaseSync(join(history, 'pengy.db'));
  try {
    migrate(drizzle({ client: db }), { migrationsFolder: join(import.meta.dirname, '../drizzle') });
    const thread = db.prepare("INSERT INTO threads(id,title,title_source,kind,model,created_at,updated_at) VALUES(?,?,'user','chat','',?,?)");
    const message = db.prepare("INSERT INTO items(thread_id,kind,json,at) VALUES(?,'user',?,?)");
    const event = db.prepare("INSERT INTO items(thread_id,kind,json,at) VALUES(?,'event',?,?)");
    db.exec('BEGIN');
    const now = Date.now();
    for (let i = 1; i <= count; i++) {
      const at = now - (count - i) * 60000;
      thread.run(`chat-${i}`, `Project review ${i}`, at, at);
      const id = `chat-${i}`;
      if (!turns) {
        message.run(id, JSON.stringify({ text: `Summarize the notes for meeting ${i}` }), at);
        continue;
      }

      const start = JSON.stringify({ type: 'run_start', threadId: id });
      const end = JSON.stringify({ type: 'run_end', threadId: id, reason: 'done' });
      for (let j = 1; j <= turns; j++) {
        const time = at - (turns - j) * 60000 - 3000;
        message.run(id, JSON.stringify({ text: `Review meeting ${i}, item ${j}. What should we verify before the next deployment?` }), time);
        event.run(id, start, time + 100);
        event.run(
          id,
          JSON.stringify({
            type: 'token',
            ns: [],
            text: `For project ${i} milestone ${j}, compare the new build with the previous release. Check error rates, response time and resource consumption with representative traffic. Confirm that the data migration preserves existing records. Record the results and flag any regressions for review. Once those checks pass, confirm who will monitor the rollout and how to revert the release if needed.`
          }),
          time + 2000
        );
        event.run(id, end, at - (turns - j) * 60000);
      }
    }

    db.exec('COMMIT');
    console.log(
      '[fixture]',
      db.prepare('SELECT count(*) AS chats FROM threads').get().chats,
      'chats',
      db.prepare('SELECT count(*) AS items FROM items').get().items,
      'items'
    );
  } finally {
    db.close();
  }
}

function measure(root, launch, seconds = 0) {
  const result = spawnSync(electron, [import.meta.filename], {
    env: { ...process.env, PENGY_USER_DATA: root, PENGY_SPIKE: '', PENGY_PROBE_SECONDS: String(seconds) },
    encoding: 'utf8',
    // A blocked SQLite call cannot handle a graceful quit. Only the isolated test child is stopped.
    killSignal: 'SIGKILL',
    timeout: 10000 + seconds * 1000
  });
  const milestones = result.stdout
    .split('\n')
    .filter((line) => /^\[(startup|composer|probe)\]/.test(line))
    .join(' ');
  if (result.error?.code === 'ETIMEDOUT') {
    console.log(launch, milestones, '[timeout]', 10000 + seconds * 1000, 'ms');
    process.exitCode = 1;

    return;
  }

  if (result.status !== 0 || !result.stdout.includes('[composer]') || !result.stdout.includes('[startup] compiled')) {
    throw result.error ?? new Error(result.stdout + result.stderr);
  }

  console.log(launch, milestones);
}

function launchProfile(db, launch, seconds = 0, cache) {
  const root = mkdtempSync(join(tmpdir(), 'pengy-startup-'));
  try {
    const config = join(root, 'private/config');
    mkdirSync(config, { recursive: true });
    writeFileSync(join(config, 'settings.json'), JSON.stringify({ onboarded: true }));
    const browser = join(root, 'private/browser');
    if (cache && db) {
      cpSync(cache, browser, { recursive: true });
    }

    if (db) {
      mkdirSync(join(root, 'private/history'), { recursive: true });
      copyFileSync(db, join(root, 'private/history/pengy.db'), constants.COPYFILE_FICLONE);
    }

    measure(root, launch, seconds);
    if (!db) {
      cpSync(browser, cache, { recursive: true });
    } else if (launch === 'fresh' && !cache) {
      measure(root, 'warm');
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

async function benchmark() {
  const [pairs, count, turns, probe] = [5, 0, 0, 0].map((fallback, i) => Number(process.argv[i + 2] ?? fallback));
  if (![pairs, count, turns, probe].every((value) => Number.isSafeInteger(value) && value >= 0)) {
    throw new Error('Expected non-negative integer arguments');
  }

  const fixture = mkdtempSync(join(tmpdir(), 'pengy-fixture-'));
  try {
    const existing = process.env.PENGY_BENCH_FIXTURE;
    if (!existing) {
      await seed(fixture, count, turns);
    }

    const path = existing || join(fixture, 'private/history/pengy.db');
    console.log('[fixture]', statSync(path).size, 'bytes');
    // Prime separately so a stalled fresh launch cannot compromise a warm-cache measurement.
    const cache = turns ? join(fixture, 'browser') : undefined;
    if (cache && pairs) {
      launchProfile(null, 'priming', 0, cache);
    }

    for (let i = 0; i < pairs; i++) {
      if (cache) {
        launchProfile(path, 'uncached');
        launchProfile(path, 'primed', 0, cache);
      } else {
        launchProfile(path, 'fresh');
      }
    }

    if (probe) {
      launchProfile(path, 'probe', probe);
    }
  } finally {
    rmSync(fixture, { recursive: true, force: true });
  }
}

if (!process.versions.electron) {
  await benchmark();
} else {
  if (!process.env.PENGY_USER_DATA) {
    throw new Error('Run node bench/startup.mjs to create an isolated profile.');
  }

  const { app } = electron;
  app.setAppPath(join(import.meta.dirname, '..'));
  app.once('browser-window-created', (_, win) => {
    win.webContents.once('dom-ready', async () => {
      const focused = await win.webContents.executeJavaScript(`new Promise(resolve => {
        function check() {
          if (!document.querySelector('#app').inert && document.activeElement instanceof HTMLTextAreaElement) {
            resolve(performance.timeOrigin + performance.now());
          } else requestAnimationFrame(check);
        }
        check();
      })`);
      console.log('[composer]', Math.round(focused - process.getCreationTime()), 'ms');
      // A draft may take focus before startup finishes. Wait for a normal handler so the warm run gets its cache.
      await win.webContents.executeJavaScript(`window.pengy.invoke('windows:id')`);
      const seconds = Number(process.env.PENGY_PROBE_SECONDS);
      if (seconds > 0) {
        const results = await win.webContents.executeJavaScript(`(async () => {
          const latencies = [], gaps = [];
          const begin = performance.now();
          let previous = begin;
          while(performance.now() - begin < ${seconds * 1000}) {
            await new Promise(done=>setTimeout(done,50));
            const start = performance.now();
            await window.pengy.invoke('windows:id');
            const end = performance.now();
            latencies.push(end-start);
            gaps.push(end-previous);
            previous=end;
          }
          function stats(values) {
            values.sort((a,b)=>a-b);
            return [values[Math.ceil(.95*values.length)-1],values.at(-1)].map(n=>+n.toFixed(2));
          }
          return {samples:latencies.length,ipcMs:stats(latencies),gapMs:stats(gaps)};
        })()`);
        console.log(
          '[probe]',
          JSON.stringify({
            ...results,
            skills: existsSync(join(process.env.PENGY_USER_DATA, 'shared/skills/builtin')),
            modelCheck: existsSync(join(process.env.PENGY_USER_DATA, 'private/config/models-refreshed-at'))
          })
        );
      }

      // Ignore outstanding provider/network shutdown work once the timed milestones have been received.
      app.exit(0);
    });
  });
  await import('../out/main/index.js');
}
