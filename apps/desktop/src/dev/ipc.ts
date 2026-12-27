import { app, type BrowserWindow } from 'electron';

// Dev check: call the real IPC surface from the real renderer with an isolated profile.
export function runIpcSpike(win: BrowserWindow) {
  win.webContents.once('did-finish-load', async () => {
    await new Promise((resolve) => setTimeout(resolve, 1200));
    const out = await win.webContents.executeJavaScript(`(async () => {
      const p = window.pengy, r = {}
      r.bridge = !!p && typeof p.invoke === 'function'
      const s0 = await p.invoke('settings:get')
      r.encryptionAvailable = s0.encryptionAvailable
      r.keysExposed = JSON.stringify(s0).includes('sk-')
      r.initialThreads = (await p.invoke('threads:list')).length
      const t = await p.invoke('threads:create', 'ipc check')
      r.created = t.title
      await p.invoke('threads:rename', t.id, 'renamed')
      r.renamed = (await p.invoke('threads:list')).find(x => x.id === t.id)?.title
      r.ws = (await p.invoke('workspace:set', '/tmp')).workspace
      r.sendWithoutWs = 'n/a'
      await p.invoke('settings:update', { activeModel: 'ollama:llama3' })
      r.model = (await p.invoke('settings:get')).activeModel
      await p.invoke('threads:delete', t.id)
      r.afterDelete = (await p.invoke('threads:list')).length
      return r
    })()`);
    console.log(`IPC>${JSON.stringify(out)}`);
    app.exit(0);
  });
}
