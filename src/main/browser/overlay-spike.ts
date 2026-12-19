import type { BrowserWindow } from 'electron'
import { app } from 'electron'
import type { BrowserService } from './service'

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

// Dev check: does the native view track the renderer's placeholder slot?
export async function runOverlaySpike(win: BrowserWindow, b: BrowserService) {
  const js = (code: string) => win.webContents.executeJavaScript(code)
  await sleep(1500)
  const out: Record<string, unknown> = {}
  const slot = () => js(`(()=>{const s=document.querySelector('[class*="border-primary"]');if(!s)return null;const r=s.getBoundingClientRect();return {x:Math.round(r.x),y:Math.round(r.y),width:Math.round(r.width),height:Math.round(r.height)}})()`)
  const state = async (label: string) => {
    out[label] = { slot: await slot(), view: b.view.getBounds(), visible: b.view.getVisible?.() }
  }
  await state('1_brief_tab')
  await js(`document.querySelector('[data-value="browser"]').dispatchEvent(new MouseEvent('mousedown',{bubbles:true}))`)
  await sleep(700)
  await state('2_browser_tab')
  await js(`dispatchEvent(new KeyboardEvent('keydown',{key:'\\\\',metaKey:true}))`)
  await sleep(900)
  await state('3_pane_collapsed')
  await js(`dispatchEvent(new KeyboardEvent('keydown',{key:'\\\\',metaKey:true}))`)
  await sleep(900)
  await state('4_pane_reopened')
  win.setSize(1100, 760)
  await sleep(900)
  await state('5_resized')
  console.log('OVERLAY>' + JSON.stringify(out, null, 1))
  app.exit(0)
}
